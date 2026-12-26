import { requireAudience } from "../studio-audience.ts";
import { guard, stale } from "../ledger.ts";
import type { CheckoutSession, CheckoutState, CheckoutStatus, CreateCheckout, PortalSession, User } from "@app-hub/contracts";
import { PolarClientError } from "@polar-sh/sdk";
import { and, count, desc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingCheckouts, billingOrders, billingSubscriptions } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { getEntitlement } from "../licenses.ts";
import { applyCheckout, inIdentityConflict } from "./apply.ts";
import { requireConfig, salesState, UNIT_CENTS } from "./offers.ts";
import { PolarCheckout } from "./payloads.ts";
import { assertPolarUrl, describePolarError, type PolarClient, polarClient, type PolarConfig, stamp } from "./polar.ts";

type Row = typeof billingCheckouts.$inferSelect;
type App = { id: string; slug: string };

/** Quá lâu mà chưa có địa chỉ thì lần gọi Polar trước đã hỏng; được phép gọi lại. */
const CREATE_LEASE_MS = 30_000;
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT = 10;
/** Thuê bao ở các trạng thái này vẫn còn thu tiền hoặc còn khôi phục được. */
const ENDED = new Set(["canceled", "incomplete_expired", "unpaid", "trial_ended"]);

const paused = () => new AppError("service_paused", "Tạm thời chưa mở bán");

const session = (row: Row): CheckoutSession => {
  if (!row.url) throw new AppError("conflict", "Phiên thanh toán đang được tạo. Thử lại sau vài giây.");
  return { id: row.id, url: row.url };
};

const sameRequest = (row: Row, input: CreateCheckout) => row.kind === input.kind && row.units === (input.units ?? null);

/** Gọi Polar cho một phiên đã ghi vào D1. Mọi giá trị lấy từ phiên, không lấy từ yêu cầu của app. */
async function openOnPolar(env: Env, db: Db, client: PolarClient, config: PolarConfig, row: Row, user: User): Promise<CheckoutSession> {
  const body = {
    products: [row.productId],
    // Đơn trả về mang đúng mã này; lúc cấp quyền phải khớp với chủ phiên.
    external_customer_id: user.id,
    currency: "usd" as const,
    allow_discount_codes: false,
    allow_trial: false,
    metadata: { checkout_ref: row.id },
    success_url: `${env.SITE_ORIGIN}/profile/?checkout=${row.id}`,
    ...(row.kind === "topup" && { units: row.units ?? row.minUnits, min_units: row.minUnits, max_units: row.maxUnits }),
  };
  try {
    const created = await client.checkouts.create({ ...body, customer_email: user.email }).catch((error: unknown) => {
      // Polar từ chối tên miền email không nhận được thư. Khách tự nhập email; tài khoản vẫn khớp theo mã.
      if (error instanceof PolarClientError && error.statusCode === 422) return client.checkouts.create(body);
      throw error;
    });
    const url = assertPolarUrl(created.url, config.environment);
    if (created.organization_id !== config.organizationId) throw new Error("Polar tạo phiên ở tổ chức khác");
    await db
      .update(billingCheckouts)
      .set({
        status: "open",
        polarCheckoutId: created.id,
        url,
        polarModifiedAt: stamp(created),
        expiresAt: new Date(created.expires_at),
        updatedAt: new Date(),
      })
      .where(eq(billingCheckouts.id, row.id));
    return { id: row.id, url };
  } catch (error) {
    console.error({ message: "polar checkout failed", checkoutId: row.id, error: describePolarError(error) });
    await db
      .update(billingCheckouts)
      .set({ status: "failed", updatedAt: new Date() })
      .where(and(eq(billingCheckouts.id, row.id), eq(billingCheckouts.status, "creating")));
    throw new AppError("service_paused", "Chưa mở được trang thanh toán. Bạn chưa bị trừ tiền, hãy thử lại.");
  }
}

/** Hỏi thẳng Polar trạng thái một phiên. Không lưu phản hồi, vì trong đó có khóa phiên và email của khách. */
export async function refreshCheckout(db: Db, client: PolarClient, config: PolarConfig, polarCheckoutId: string): Promise<void> {
  const askedAt = new Date();
  const checkout = PolarCheckout.parse(await client.checkouts.get(polarCheckoutId));
  if (checkout.id !== polarCheckoutId || checkout.organization_id !== config.organizationId) {
    throw new Error("Polar trả về phiên khác với phiên đã hỏi");
  }
  await applyCheckout(db, config, checkout, askedAt);
}

/**
 * Pro chỉ mua khi chưa có thuê bao nào còn sống. Trả về phiên đang mở nếu có.
 * Phiên có thể đã trả tiền chỉ được thay khi chính Polar nói nó đã hỏng hoặc hết hạn; không hỏi được thì vẫn khóa.
 */
async function reuseOpenPro(
  db: Db,
  client: PolarClient,
  config: PolarConfig,
  appId: string,
  userId: string,
  now: Date,
): Promise<Row | null> {
  const mine = and(
    eq(billingCheckouts.appId, appId),
    eq(billingCheckouts.environment, config.environment),
    eq(billingCheckouts.userId, userId),
    eq(billingCheckouts.kind, "pro"),
  );
  await db
    .update(billingCheckouts)
    .set({ status: "failed", updatedAt: now })
    .where(and(mine, eq(billingCheckouts.status, "creating"), lt(billingCheckouts.updatedAt, new Date(now.getTime() - CREATE_LEASE_MS))));
  const current = async () => {
    const subscriptions = await db
      .select({ status: billingSubscriptions.status })
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.appId, appId),
          eq(billingSubscriptions.environment, config.environment),
          eq(billingSubscriptions.userId, userId),
        ),
      );
    if (subscriptions.some(({ status }) => !ENDED.has(status))) {
      throw new AppError("conflict", "Bạn đã có thuê bao Pro. Mở phần quản lý thuê bao để gia hạn hoặc cập nhật thẻ.");
    }
    const row = await db
      .select()
      .from(billingCheckouts)
      .where(and(mine, inArray(billingCheckouts.status, ["creating", "open", "processing"])))
      .get();
    return row ?? null;
  };
  const unsure = (row: Row) => row.status === "processing" || (row.status === "open" && !!row.expiresAt && row.expiresAt < now);
  let row = await current();
  if (row?.polarCheckoutId && unsure(row)) {
    try {
      await refreshCheckout(db, client, config, row.polarCheckoutId);
    } catch (error) {
      console.error({ message: "polar checkout refresh failed", checkoutId: row.id, error: describePolarError(error) });
    }
    row = await current();
  }
  if (row && unsure(row)) throw new AppError("conflict", "Lần thanh toán trước đang được xác nhận");
  return row;
}

export async function createCheckout(env: Env, db: Db, app: App, user: User, input: CreateCheckout): Promise<CheckoutSession> {
  const now = new Date();
  const { config, offer, selling } = await salesState(env, db, app.id);
  if (!config) throw paused();
  const mine = and(
    eq(billingCheckouts.appId, app.id),
    eq(billingCheckouts.environment, config.environment),
    eq(billingCheckouts.userId, user.id),
  );
  const byKey = () =>
    db
      .select()
      .from(billingCheckouts)
      .where(and(mine, eq(billingCheckouts.requestKey, input.requestKey)))
      .get();

  // Tìm yêu cầu cũ trước khi xét giá hay công tắc: gửi lại phải nhận đúng phiên cũ dù cấu hình đã đổi.
  const existing = await byKey();
  if (existing) {
    if (!sameRequest(existing, input)) throw new AppError("request_key_conflict", "Mã yêu cầu này đã dùng cho một lần mua khác");
    if (existing.url) return session(existing);
  }
  const client = polarClient(config);
  if (!selling || !offer || !client) throw paused();
  const audience = await requireAudience(db, app.id, user.id);
  const { values } = offer;

  if (input.kind === "topup") {
    const entitlement = await getEntitlement(db, app.id, user.id, now);
    if (!entitlement.active || entitlement.plan !== "pro")
      throw new AppError("plan_required", "Cần gói Pro đang hoạt động để nạp thêm credit");
    if (input.units !== undefined && (input.units < values.minTopUpUsd || input.units > values.maxTopUpUsd)) {
      throw new AppError("invalid_state", `Mỗi lần nạp từ $${values.minTopUpUsd} đến $${values.maxTopUpUsd}`);
    }
  } else {
    const open = await reuseOpenPro(db, client, config, app.id, user.id, now);
    if (open && open.id !== existing?.id) return session(open);
  }

  if (existing) {
    // Lần gọi trước không lấy được địa chỉ, nên khách chưa thể trả tiền ở phiên đó. Giữ nguyên giá đã chép.
    const claimed = await db
      .update(billingCheckouts)
      .set({ status: "creating", updatedAt: now })
      .where(
        and(
          audience,
          eq(billingCheckouts.id, existing.id),
          isNull(billingCheckouts.url),
          eq(billingCheckouts.updatedAt, existing.updatedAt),
          existing.status === "creating" ? lt(billingCheckouts.updatedAt, new Date(now.getTime() - CREATE_LEASE_MS)) : undefined,
        ),
      )
      .returning()
      .get();
    if (!claimed) return session((await byKey()) ?? existing);
    return openOnPolar(env, db, client, config, claimed, user);
  }

  const recent = await db
    .select({ total: count() })
    .from(billingCheckouts)
    .where(and(mine, gt(billingCheckouts.createdAt, new Date(now.getTime() - RATE_WINDOW_MS))))
    .get();
  if ((recent?.total ?? 0) >= RATE_LIMIT) throw new AppError("rate_limited", "Bạn vừa mở quá nhiều phiên thanh toán. Thử lại sau ít phút.");

  const productId = input.kind === "pro" ? values.proProductId : values.topUpProductId;
  if (!productId) throw paused();
  const topUp = input.kind === "topup";
  try {
    const insert = db
      .insert(billingCheckouts)
      .values({
        appId: app.id,
        environment: config.environment,
        organizationId: config.organizationId,
        userId: user.id,
        requestKey: input.requestKey,
        kind: input.kind,
        offerId: offer.id,
        productId,
        units: input.units ?? null,
        // Khách đã chọn số tiền trong app thì khóa đúng số đó; chưa chọn thì cho chọn từ mức tối thiểu.
        minUnits: topUp ? (input.units ?? values.minTopUpUsd) : null,
        maxUnits: topUp ? (input.units ?? values.maxTopUpUsd) : null,
        unitPriceCents: topUp ? UNIT_CENTS : values.proPriceCents,
        unitCredits: topUp ? values.creditsPerUsd : values.proCredits,
      })
      .returning();
    const [, [row]] = await db.batch([guard(db, audience), insert]);
    if (!row) throw paused();
    return await openOnPolar(env, db, client, config, row, user);
  } catch (error) {
    if (stale(error)) throw paused();
    if (!isUniqueViolation(error)) throw error;
    // Hai yêu cầu cùng lúc: bên thua dùng phiên của bên thắng.
    const winner = await byKey();
    if (winner && !sameRequest(winner, input)) throw new AppError("request_key_conflict", "Mã yêu cầu này đã dùng cho một lần mua khác");
    if (winner) return session(winner);
    throw new AppError("conflict", "Phiên thanh toán đang được tạo. Thử lại sau vài giây.");
  }
}

function publicStatus(row: Row, now: Date): CheckoutStatus {
  switch (row.status) {
    case "processing":
    case "closed":
      return "processing";
    case "expired":
    case "failed":
      return row.status;
    default:
      return row.expiresAt && row.expiresAt < now ? "expired" : "open";
  }
}

/** Trạng thái đọc từ đơn đã xử lý, không đọc từ việc trình duyệt quay về. */
export async function getCheckout(env: Env, db: Db, appId: string, userId: string, id: string): Promise<CheckoutState> {
  const config = requireConfig(env);
  const row = await db
    .select()
    .from(billingCheckouts)
    .where(
      and(
        eq(billingCheckouts.id, id),
        eq(billingCheckouts.organizationId, config.organizationId),
        eq(billingCheckouts.appId, appId),
        eq(billingCheckouts.userId, userId),
        eq(billingCheckouts.environment, config.environment),
      ),
    )
    .get();
  if (!row) throw notFound("phiên thanh toán");
  // Các đơn gia hạn cũng trỏ về phiên này; đơn đầu tiên mới là kết quả của lần mua.
  const order = await db
    .select({ fulfillment: billingOrders.fulfillment, credits: billingOrders.credits })
    .from(billingOrders)
    .where(eq(billingOrders.checkoutId, row.id))
    .orderBy(billingOrders.polarCreatedAt)
    .limit(1)
    .get();
  const base = { id: row.id, kind: row.kind };
  if (order?.fulfillment === "granted") return { ...base, status: "paid", credits: order.credits };
  if (order && order.fulfillment !== "waiting") return { ...base, status: "review", credits: null };
  return { ...base, status: publicStatus(row, new Date()), credits: null };
}

/** Phiên quản lý thuê bao, gắn với khách hàng Polar lấy từ chính đơn của người này. */
export async function createPortal(env: Env, db: Db, appId: string, userId: string): Promise<PortalSession> {
  const config = requireConfig(env);
  const client = polarClient(config);
  if (!client) throw paused();
  const order = await db
    .select({ customerId: billingOrders.polarCustomerId })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.appId, appId),
        eq(billingOrders.userId, userId),
        eq(billingOrders.environment, config.environment),
        eq(billingOrders.organizationId, config.organizationId),
        // Đơn chưa khớp người mua có thể chứa mã khách hàng của người khác.
        eq(billingOrders.fulfillment, "granted"),
        sql`NOT ${inIdentityConflict}`,
      ),
    )
    .orderBy(desc(billingOrders.polarCreatedAt))
    .limit(1)
    .get();
  if (!order) throw notFound("lần mua nào của bạn");
  // Trang quản lý cho xem hóa đơn và thẻ, nên một mã khách hàng dính tới hai người thì không mở cho ai.
  const shared = await db
    .select({ id: billingOrders.id })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.environment, config.environment),
        eq(billingOrders.organizationId, config.organizationId),
        eq(billingOrders.polarCustomerId, order.customerId),
        eq(billingOrders.fulfillment, "granted"),
        ne(billingOrders.userId, userId),
      ),
    )
    .limit(1)
    .get();
  if (shared) {
    console.error({ message: "polar customer shared by two users", orderId: shared.id });
    throw notFound("lần mua nào của bạn");
  }
  try {
    const created = await client.customerSessions.create({ customer_id: order.customerId, return_url: `${env.SITE_ORIGIN}/profile/` });
    return { url: assertPolarUrl(created.customer_portal_url, config.environment) };
  } catch (error) {
    console.error({ message: "polar portal failed", error: describePolarError(error) });
    throw new AppError("service_paused", "Chưa mở được trang quản lý thuê bao. Hãy thử lại.");
  }
}
