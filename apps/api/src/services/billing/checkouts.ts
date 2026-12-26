import type {
  CheckoutSession,
  CheckoutState,
  CheckoutStatus,
  CreateCheckout,
  PortalSession,
  User,
} from "@app-hub/contracts";
import { PolarClientError } from "@polar-sh/sdk";
import { and, count, desc, eq, gt, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingCheckouts, billingOrders } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { guard, stale } from "../ledger.ts";
import { dbTime } from "../studio-access.ts";
import { requireAudience } from "../studio-audience.ts";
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
/** Các trạng thái khác vẫn còn thu tiền hoặc còn khôi phục được. */
const ENDED = ["canceled", "incomplete_expired", "unpaid", "trial_ended"];

const paused = () => new AppError("service_paused", "Tạm thời chưa mở bán");

const pending = () => new AppError("conflict", "Phiên thanh toán đang được tạo. Thử lại sau vài giây.");

const session = (row: Row | undefined): CheckoutSession => {
  if (!row?.url || !row.polarCheckoutId) throw pending();
  return { id: row.id, url: assertPolarUrl(row.url, row.environment) };
};

const sameRequest = (row: Row, input: CreateCheckout) => row.kind === input.kind && row.units === (input.units ?? null);

const owner = (config: PolarConfig, appId: string, userId: string) =>
  and(
    eq(billingCheckouts.environment, config.environment),
    eq(billingCheckouts.organizationId, config.organizationId),
    eq(billingCheckouts.appId, appId),
    eq(billingCheckouts.userId, userId),
  );

// Cùng điều kiện cho lần kiểm tra sớm và lần ghi. Dùng giờ của D1 để xét cả kỳ hết hạn giữa hai lần.
function eligibility(config: PolarConfig, appId: string, userId: string, kind: CreateCheckout["kind"]) {
  if (kind === "pro") {
    return sql`NOT EXISTS (SELECT 1 FROM billing_subscriptions
      WHERE appId=${appId} AND userId=${userId} AND environment=${config.environment}
      AND organizationId=${config.organizationId} AND status NOT IN ${ENDED})`;
  }
  return sql`(EXISTS (SELECT 1 FROM licenses WHERE appId=${appId} AND userId=${userId}
    AND plan='pro' AND status='active' AND (expiresAt IS NULL OR expiresAt>${dbTime}))
    OR EXISTS (SELECT 1 FROM credit_lots l JOIN credit_accounts a ON a.id=l.accountId
      WHERE a.appId=${appId} AND a.userId=${userId} AND l.source='pro'
      AND l.startsAt<=${dbTime} AND l.expiresAt>${dbTime} AND (l.revokedAt IS NULL OR l.revokedAt>${dbTime})))`;
}

// Khi chưa có phiên Polar, updatedAt là phiên bản của lượt tạo. Tăng kể cả khi hai lần ghi cùng mili giây.
const nextVersion = sql`max(${dbTime}, updatedAt+1, createdAt+1)`;
const unbound = and(isNull(billingCheckouts.url), isNull(billingCheckouts.polarCheckoutId));
const expiredLease = and(
  unbound,
  eq(billingCheckouts.status, "creating"),
  lt(billingCheckouts.updatedAt, sql`${dbTime} - ${CREATE_LEASE_MS}`),
);

const checkoutIntent = (config: PolarConfig, row: Row) =>
  and(
    owner(config, row.appId, row.userId),
    eq(billingCheckouts.id, row.id),
    eq(billingCheckouts.requestKey, row.requestKey),
    eq(billingCheckouts.kind, row.kind),
    eq(billingCheckouts.offerId, row.offerId),
    eq(billingCheckouts.productId, row.productId),
    row.units === null ? isNull(billingCheckouts.units) : eq(billingCheckouts.units, row.units),
  );

/** Gọi Polar cho một phiên đã ghi vào D1. Mọi giá trị lấy từ phiên, không lấy từ yêu cầu của app. */
async function openOnPolar(
  env: Env,
  db: Db,
  client: PolarClient,
  config: PolarConfig,
  row: Row,
  user: User,
  allowed: SQL,
): Promise<CheckoutSession> {
  const intent = checkoutIntent(config, row);
  const attempt = and(
    intent,
    unbound,
    eq(billingCheckouts.status, "creating"),
    eq(billingCheckouts.updatedAt, row.updatedAt),
  );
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
    const created = await client.checkouts.create({ ...body, customer_email: user.email }).catch(async (error: unknown) => {
      // Polar từ chối tên miền email không nhận được thư. Khách tự nhập email; tài khoản vẫn khớp theo mã.
      if (!(error instanceof PolarClientError && error.statusCode === 422)) throw error;
      await guard(db, sql`(${allowed}) AND EXISTS (SELECT 1 FROM billing_checkouts WHERE ${attempt})`);
      return client.checkouts.create(body);
    });
    const url = assertPolarUrl(created.url, config.environment);
    const checkout = PolarCheckout.parse(created);
    if (
      checkout.organization_id !== config.organizationId ||
      checkout.status !== "open" ||
      !checkout.expires_at ||
      Date.parse(checkout.expires_at) <= Date.now() ||
      (created.external_customer_id != null && created.external_customer_id !== user.id) ||
      (created.product_id != null && created.product_id !== row.productId) ||
      (row.kind === "topup" && created.units != null && created.units !== body.units) ||
      (checkout.metadata["checkout_ref"] !== undefined && checkout.metadata["checkout_ref"] !== row.id)
    )
      throw new Error("Polar trả về phiên không khớp yêu cầu");
    const saved = await db
      .update(billingCheckouts)
      .set({
        status: "open",
        polarCheckoutId: checkout.id,
        url,
        polarModifiedAt: stamp(checkout),
        expiresAt: new Date(checkout.expires_at),
        updatedAt: new Date(),
      })
      .where(attempt)
      .returning()
      .get();
    if (saved) return session(saved);
  } catch (error) {
    console.error({ message: "polar checkout failed", checkoutId: row.id, error: describePolarError(error) });
    const failed = await db
      .update(billingCheckouts)
      .set({ status: "failed", updatedAt: nextVersion })
      .where(attempt)
      .returning({ id: billingCheckouts.id })
      .get();
    if (failed) throw new AppError("service_paused", "Chưa mở được trang thanh toán. Bạn chưa bị trừ tiền, hãy thử lại.");
  }
  // Lượt khác đã giành quyền tạo hoặc D1 đã lưu nhưng mất phản hồi. Chỉ trả địa chỉ đã ghi bền vững.
  return session(await db.select().from(billingCheckouts).where(intent).get());
}

/** Hỏi thẳng Polar trạng thái một phiên. Không lưu phản hồi, vì trong đó có khóa phiên và email của khách. */
export async function refreshCheckout(
  db: Db,
  client: PolarClient,
  config: PolarConfig,
  polarCheckoutId: string,
): Promise<void> {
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
  requireEligible: () => Promise<void>,
): Promise<Row | null> {
  const mine = and(owner(config, appId, userId), eq(billingCheckouts.kind, "pro"));
  const now = new Date();
  const current = async () => {
    await requireEligible();
    const row = await db
      .select()
      .from(billingCheckouts)
      .where(and(mine, inArray(billingCheckouts.status, ["creating", "open", "processing"]), sql`NOT (${expiredLease})`))
      .get();
    return row ?? null;
  };
  const unsure = (row: Row) =>
    row.status === "processing" || (row.status === "open" && !!row.expiresAt && row.expiresAt < now);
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

export async function createCheckout(
  env: Env,
  db: Db,
  app: App,
  user: User,
  input: CreateCheckout,
): Promise<CheckoutSession> {
  const { config, offer, selling } = await salesState(env, db, app.id);
  if (!config) throw paused();
  const mine = owner(config, app.id, user.id);
  const byKey = async () => {
    const row = await db
      .select()
      .from(billingCheckouts)
      .where(and(mine, eq(billingCheckouts.requestKey, input.requestKey)))
      .get();
    if (row && !sameRequest(row, input))
      throw new AppError("request_key_conflict", "Mã yêu cầu này đã dùng cho một lần mua khác");
    return row;
  };

  // Phiên đã có địa chỉ giữ giá và được trả lại dù công tắc bán hay nhóm thử đã thay đổi.
  const existing = await byKey();
  if (existing?.url) return session(existing);
  if (existing && (existing.polarCheckoutId || !["creating", "failed"].includes(existing.status))) throw pending();
  const client = polarClient(config);
  if (!selling || !offer || !client) throw paused();
  const audience = await requireAudience(db, app.id, user.id);
  const eligible = eligibility(config, app.id, user.id, input.kind);
  const requireEligible = async () => {
    if ((await db.get<{ ok: number }>(sql`SELECT ${eligible} AS ok`)).ok) return;
    if (input.kind === "topup") throw new AppError("plan_required", "Cần gói Pro đang hoạt động để nạp thêm credit");
    throw new AppError("conflict", "Bạn đã có thuê bao Pro. Mở phần quản lý thuê bao để gia hạn hoặc cập nhật thẻ.");
  };
  const { values } = offer;
  const topUp = input.kind === "topup";
  if (topUp) {
    await requireEligible();
    if (input.units !== undefined && (input.units < values.minTopUpUsd || input.units > values.maxTopUpUsd)) {
      throw new AppError("invalid_state", `Mỗi lần nạp từ $${values.minTopUpUsd} đến $${values.maxTopUpUsd}`);
    }
  } else {
    const open = await reuseOpenPro(db, client, config, app.id, user.id, requireEligible);
    if (open && open.id !== existing?.id) {
      const winner = await byKey();
      return session(winner ?? open);
    }
  }

  if (!existing) {
    const recent = await db
      .select({ total: count() })
      .from(billingCheckouts)
      .where(and(mine, gt(billingCheckouts.createdAt, new Date(Date.now() - RATE_WINDOW_MS))))
      .get();
    if ((recent?.total ?? 0) >= RATE_LIMIT)
      throw new AppError("rate_limited", "Bạn vừa mở quá nhiều phiên thanh toán. Thử lại sau ít phút.");
  }

  const productId = topUp ? values.topUpProductId : values.proProductId;
  if (!productId) throw paused();
  // Chưa trả địa chỉ thì chưa được bán theo bản giá đã gỡ, cũng không âm thầm thay giá cho cùng mã.
  if (existing && existing.offerId !== offer.id)
    throw new AppError("conflict", "Bảng giá đã đổi. Vui lòng tạo yêu cầu mới.");
  const allowed = sql`(${audience}) AND (${eligible})
    AND EXISTS (SELECT 1 FROM billing_settings WHERE appId=${app.id} AND environment=${config.environment} AND salesEnabled=1)
    AND EXISTS (SELECT 1 FROM billing_offers WHERE id=${offer.id} AND appId=${app.id} AND environment=${config.environment}
      AND organizationId=${config.organizationId} AND revision=${offer.revision} AND status='published')`;

  const claim =
    existing &&
    and(
      checkoutIntent(config, existing),
      eq(billingCheckouts.updatedAt, existing.updatedAt),
      existing.status === "creating" ? expiredLease : and(unbound, eq(billingCheckouts.status, "failed")),
    );
  const write = claim
    ? db.update(billingCheckouts).set({ status: "creating", updatedAt: nextVersion }).where(claim).returning()
    : db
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
          createdAt: dbTime,
          updatedAt: dbTime,
        })
        .returning();
  let claimed: Row | undefined;
  try {
    const check = guard(db, allowed);
    if (topUp) {
      claimed = (await db.batch([check, write]))[1][0];
    } else {
      // Chỉ bỏ lượt Pro cũ khi thay được bằng lượt mới trong cùng giao dịch. Cùng mã thì tự giành lại.
      const release = db
        .update(billingCheckouts)
        .set({ status: "failed", updatedAt: nextVersion })
        .where(
          and(
            mine,
            eq(billingCheckouts.kind, "pro"),
            ne(billingCheckouts.requestKey, input.requestKey),
            expiredLease,
            claim && sql`EXISTS (SELECT 1 FROM billing_checkouts WHERE ${claim})`,
          ),
        );
      claimed = (await db.batch([check, release, write]))[2][0];
    }
  } catch (error) {
    if (!stale(error) && !isUniqueViolation(error)) throw error;
    const winner = await byKey();
    if (winner?.url) return session(winner);
    if (!stale(error)) throw pending();
    await requireEligible();
    throw paused();
  }
  if (!claimed) return session(await byKey());
  return openOnPolar(env, db, client, config, claimed, user, allowed);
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
