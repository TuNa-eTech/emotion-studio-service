import type {
  BillingProvider,
  CheckoutSession,
  CheckoutState,
  CheckoutStatus,
  CreateCheckout,
  PortalSession,
  User,
} from "@app-hub/contracts";
import { and, count, desc, eq, gt, inArray, isNull, lt, ne, sql, type SQL } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingCheckouts, billingOrders, billingSubscriptions } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { guard, stale } from "../ledger.ts";
import { dbTime } from "../studio-access.ts";
import { requireAudience } from "../studio-audience.ts";
import { applyCheckout, inIdentityConflict } from "./apply.ts";
import { salesState } from "./offers.ts";
import { describeError } from "./providers/errors.ts";
import { stamp } from "./providers/keys.ts";
import { moduleOf } from "./providers/modules.ts";
import { billingEnvironment, loadGateway } from "./providers/registry.ts";
import { type Gateway, type ProductIds, type Scope, UNIT_CENTS } from "./providers/types.ts";
import { inEnvironment } from "./scope.ts";

type Row = typeof billingCheckouts.$inferSelect;
type App = { id: string; slug: string };

/** Quá lâu mà chưa có địa chỉ thì lần gọi cổng trước đã hỏng; được phép gọi lại. */
const CREATE_LEASE_MS = 30_000;
const RATE_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT = 10;
/** Các trạng thái khác vẫn còn thu tiền hoặc còn khôi phục được. */
const ENDED = ["canceled", "incomplete_expired", "unpaid", "trial_ended"];

const paused = () => new AppError("service_paused", "Tạm thời chưa mở bán");

const outdated = () =>
  new AppError("service_paused", "Bản ứng dụng này chưa mở được trang thanh toán hiện tại. Hãy cập nhật ứng dụng hoặc mua trên trang web.");

const pending = () => new AppError("conflict", "Phiên thanh toán đang được tạo. Thử lại sau vài giây.");

const session = (row: Row | undefined): CheckoutSession => {
  if (!row?.url || !row.polarCheckoutId) throw pending();
  return { id: row.id, url: moduleOf(row.provider).assertUrl(row.url, row.environment), provider: row.provider };
};

const sameRequest = (row: Row, input: CreateCheckout) => row.kind === input.kind && row.units === (input.units ?? null);

const owner = (env: Env, appId: string, userId: string) =>
  and(inEnvironment(env, billingCheckouts), eq(billingCheckouts.appId, appId), eq(billingCheckouts.userId, userId));

// Cùng điều kiện cho lần kiểm tra sớm và lần ghi. Dùng giờ của D1 để xét cả kỳ hết hạn giữa hai lần.
function eligibility(env: Env, appId: string, userId: string, kind: CreateCheckout["kind"]) {
  if (kind === "pro") {
    // Thuê bao ở cổng nào cũng tính: đổi cổng không được bán Pro lần thứ hai cho người đang trả tiền.
    return sql`NOT EXISTS (SELECT 1 FROM billing_subscriptions
      WHERE appId=${appId} AND userId=${userId} AND environment=${billingEnvironment(env)}
      AND (provider<>'polar' OR organizationId=${env.POLAR_ORGANIZATION_ID}) AND status NOT IN ${ENDED})`;
  }
  return sql`(EXISTS (SELECT 1 FROM licenses WHERE appId=${appId} AND userId=${userId}
    AND plan='pro' AND status='active' AND (expiresAt IS NULL OR expiresAt>${dbTime}))
    OR EXISTS (SELECT 1 FROM credit_lots l JOIN credit_accounts a ON a.id=l.accountId
      WHERE a.appId=${appId} AND a.userId=${userId} AND l.source='pro'
      AND l.startsAt<=${dbTime} AND l.expiresAt>${dbTime} AND (l.revokedAt IS NULL OR l.revokedAt>${dbTime})))`;
}

// Khi chưa có phiên bên cổng, updatedAt là phiên bản của lượt tạo. Tăng kể cả khi hai lần ghi cùng mili giây.
const nextVersion = sql`max(${dbTime}, updatedAt+1, createdAt+1)`;
const unbound = and(isNull(billingCheckouts.url), isNull(billingCheckouts.polarCheckoutId));
const expiredLease = and(
  unbound,
  eq(billingCheckouts.status, "creating"),
  lt(billingCheckouts.updatedAt, sql`${dbTime} - ${CREATE_LEASE_MS}`),
);

const checkoutIntent = (env: Env, row: Row) =>
  and(
    owner(env, row.appId, row.userId),
    eq(billingCheckouts.provider, row.provider),
    eq(billingCheckouts.organizationId, row.organizationId),
    eq(billingCheckouts.id, row.id),
    eq(billingCheckouts.requestKey, row.requestKey),
    eq(billingCheckouts.kind, row.kind),
    eq(billingCheckouts.offerId, row.offerId),
    eq(billingCheckouts.productId, row.productId),
    row.units === null ? isNull(billingCheckouts.units) : eq(billingCheckouts.units, row.units),
  );

/** Gọi cổng cho một phiên đã ghi vào D1. Mọi giá trị lấy từ phiên, không lấy từ yêu cầu của app. */
async function openAtProvider(env: Env, db: Db, gateway: Gateway, row: Row, user: User, allowed: SQL): Promise<CheckoutSession> {
  const intent = checkoutIntent(env, row);
  const attempt = and(
    intent,
    unbound,
    eq(billingCheckouts.status, "creating"),
    eq(billingCheckouts.updatedAt, row.updatedAt),
  );
  try {
    const { checkout, url } = await gateway.createCheckout({
      ref: row.id,
      user: { id: user.id, email: user.email },
      productId: row.productId,
      kind: row.kind,
      units: row.units,
      minUnits: row.minUnits,
      maxUnits: row.maxUnits,
      returnUrl: `${env.SITE_ORIGIN}/profile/?checkout=${row.id}`,
      recheck: () => guard(db, sql`(${allowed}) AND EXISTS (SELECT 1 FROM billing_checkouts WHERE ${attempt})`).then(() => undefined),
    });
    if (
      checkout.organization_id !== gateway.organizationId ||
      checkout.status !== "open" ||
      !checkout.expires_at ||
      Date.parse(checkout.expires_at) <= Date.now() ||
      (checkout.metadata["checkout_ref"] !== undefined && checkout.metadata["checkout_ref"] !== row.id)
    )
      throw new Error("provider returned a mismatched checkout");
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
    console.error({ message: "checkout failed", provider: row.provider, checkoutId: row.id, error: describeError(error) });
    const failed = await db
      .update(billingCheckouts)
      .set({ status: "failed", updatedAt: nextVersion })
      .where(attempt)
      .returning({ id: billingCheckouts.id })
      .get();
    // Lỗi có lời giải thích cho khách, ví dụ số tiền vượt mức của cổng.
    if (failed && error instanceof AppError) throw error;
    if (failed) throw new AppError("service_paused", "Chưa mở được trang thanh toán. Bạn chưa bị trừ tiền, hãy thử lại.");
  }
  // Lượt khác đã giành quyền tạo hoặc D1 đã lưu nhưng mất phản hồi. Chỉ trả địa chỉ đã ghi bền vững.
  return session(await db.select().from(billingCheckouts).where(intent).get());
}

/** Hỏi thẳng cổng trạng thái một phiên. Không lưu phản hồi, vì trong đó có khóa phiên và email của khách. */
export async function refreshCheckout(db: Db, gateway: Gateway, checkoutId: string): Promise<void> {
  const askedAt = new Date();
  const checkout = await gateway.getCheckout(checkoutId);
  if (checkout.id !== checkoutId || checkout.organization_id !== gateway.organizationId) {
    throw new Error("provider returned another checkout");
  }
  await applyCheckout(db, gateway, checkout, askedAt);
}

/**
 * Pro chỉ mua khi chưa có thuê bao nào còn sống. Trả về phiên đang mở nếu có.
 * Phiên có thể đã trả tiền chỉ được thay khi chính cổng nói nó đã hỏng hoặc hết hạn; không hỏi được thì vẫn khóa.
 */
async function reuseOpenPro(
  env: Env,
  db: Db,
  appId: string,
  userId: string,
  requireEligible: () => Promise<void>,
): Promise<Row | null> {
  const mine = and(owner(env, appId, userId), eq(billingCheckouts.kind, "pro"));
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
      // Phiên có thể mở ở cổng cũ trước khi đổi cổng. Chỉ cổng đó mới biết khách đã trả tiền chưa.
      const gateway = await loadGateway(env, db, row.provider);
      if (gateway?.canCall && gateway.organizationId === row.organizationId) await refreshCheckout(db, gateway, row.polarCheckoutId);
    } catch (error) {
      console.error({ message: "checkout refresh failed", provider: row.provider, checkoutId: row.id, error: describeError(error) });
    }
    row = await current();
  }
  if (row && unsure(row)) throw new AppError("conflict", "Lần thanh toán trước đang được xác nhận");
  return row;
}

/** Sản phẩm Polar cố định theo bản giá. Sản phẩm cổng khác có thể vừa được thay, nên phải kiểm tra lại lúc ghi. */
const onSaleAt = ({ provider, organizationId }: Scope, offerId: string, { proProductId, topUpProductId }: ProductIds) =>
  provider === "polar"
    ? sql`1`
    : sql`EXISTS (SELECT 1 FROM billing_offer_products WHERE offerId=${offerId} AND provider=${provider}
        AND accountId=${organizationId} AND proProductId=${proProductId} AND topUpProductId=${topUpProductId})`;

export async function createCheckout(
  env: Env,
  db: Db,
  app: App,
  user: User,
  input: CreateCheckout,
  providers: BillingProvider[],
): Promise<CheckoutSession> {
  const { environment, gateway, offer, products, selling } = await salesState(env, db, app.id);
  if (!gateway) throw paused();
  const mine = owner(env, app.id, user.id);
  const reply = (row: Row | undefined) => {
    if (row && !providers.includes(row.provider)) throw outdated();
    return session(row);
  };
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
  if (existing?.url) return reply(existing);
  if (existing && (existing.polarCheckoutId || !["creating", "failed"].includes(existing.status))) throw pending();
  if (!selling || !offer || !products) throw paused();
  if (!providers.includes(gateway.provider)) throw outdated();
  const audience = await requireAudience(db, app.id, user.id);
  const eligible = eligibility(env, app.id, user.id, input.kind);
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
    const open = await reuseOpenPro(env, db, app.id, user.id, requireEligible);
    if (open && open.id !== existing?.id) {
      const winner = await byKey();
      return reply(winner ?? open);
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

  const productId = topUp ? products.topUpProductId : products.proProductId;
  if (!productId) throw paused();
  // Chưa trả địa chỉ thì chưa được bán theo bản giá đã gỡ, cũng không âm thầm thay giá cho cùng mã.
  if (
    existing &&
    (existing.offerId !== offer.id ||
      existing.productId !== productId ||
      existing.provider !== gateway.provider ||
      existing.organizationId !== gateway.organizationId)
  )
    throw new AppError("conflict", "Bảng giá đã đổi. Vui lòng tạo yêu cầu mới.");
  const allowed = sql`(${audience}) AND (${eligible})
    AND EXISTS (SELECT 1 FROM billing_settings WHERE appId=${app.id} AND environment=${environment}
      AND salesEnabled=1 AND activeProvider=${gateway.provider})
    AND EXISTS (SELECT 1 FROM billing_offers WHERE id=${offer.id} AND appId=${app.id} AND environment=${environment}
      AND organizationId=${offer.organizationId} AND revision=${offer.revision} AND status='published')
    AND ${onSaleAt(gateway, offer.id, products)}`;

  const claim =
    existing &&
    and(
      checkoutIntent(env, existing),
      eq(billingCheckouts.updatedAt, existing.updatedAt),
      existing.status === "creating" ? expiredLease : and(unbound, eq(billingCheckouts.status, "failed")),
    );
  const write = claim
    ? db.update(billingCheckouts).set({ status: "creating", updatedAt: nextVersion }).where(claim).returning()
    : db
        .insert(billingCheckouts)
        .values({
          appId: app.id,
          provider: gateway.provider,
          environment,
          organizationId: gateway.organizationId,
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
    if (winner?.url) return reply(winner);
    if (!stale(error)) throw pending();
    await requireEligible();
    throw paused();
  }
  if (!claimed) return reply(await byKey());
  return openAtProvider(env, db, gateway, claimed, user, allowed);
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
  const row = await db
    .select()
    .from(billingCheckouts)
    .where(
      and(
        eq(billingCheckouts.id, id),
        owner(env, appId, userId),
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

/**
 * Phiên quản lý thuê bao, gắn với mã khách hàng lấy từ chính đơn của người này.
 * Khách từng mua ở hai cổng thì mở trang của cổng đang giữ thuê bao còn chạy, vì ở đó mới hủy hay đổi thẻ được.
 */
export async function createPortal(
  env: Env,
  db: Db,
  appId: string,
  userId: string,
  providers: BillingProvider[],
): Promise<PortalSession> {
  const order = await db
    .select({
      provider: billingOrders.provider,
      organizationId: billingOrders.organizationId,
      customerId: billingOrders.polarCustomerId,
    })
    .from(billingOrders)
    .leftJoin(
      billingSubscriptions,
      and(
        eq(billingSubscriptions.environment, billingOrders.environment),
        eq(billingSubscriptions.provider, billingOrders.provider),
        eq(billingSubscriptions.polarSubscriptionId, billingOrders.polarSubscriptionId),
        eq(billingSubscriptions.userId, billingOrders.userId),
        isNull(billingSubscriptions.endedAt),
      ),
    )
    .where(
      and(
        inEnvironment(env, billingOrders),
        eq(billingOrders.appId, appId),
        eq(billingOrders.userId, userId),
        // Đơn chưa khớp người mua có thể chứa mã khách hàng của người khác.
        eq(billingOrders.fulfillment, "granted"),
        sql`NOT ${inIdentityConflict}`,
      ),
    )
    .orderBy(sql`${billingSubscriptions.id} IS NULL`, desc(billingOrders.polarCreatedAt))
    .limit(1)
    .get();
  if (!order) throw notFound("lần mua nào của bạn");
  // Trang quản lý cho xem hóa đơn và thẻ, nên một mã khách hàng dính tới hai người thì không mở cho ai.
  const shared = await db
    .select({ id: billingOrders.id })
    .from(billingOrders)
    .where(
      and(
        inEnvironment(env, billingOrders),
        eq(billingOrders.provider, order.provider),
        eq(billingOrders.polarCustomerId, order.customerId),
        eq(billingOrders.fulfillment, "granted"),
        ne(billingOrders.userId, userId),
      ),
    )
    .limit(1)
    .get();
  if (shared) {
    console.error({ message: "billing customer shared by two users", provider: order.provider, orderId: shared.id });
    throw notFound("lần mua nào của bạn");
  }
  if (!providers.includes(order.provider)) throw outdated();
  const gateway = await loadGateway(env, db, order.provider);
  if (!gateway?.canCall || gateway.organizationId !== order.organizationId) throw paused();
  try {
    return { url: await gateway.createPortal(order.customerId, `${env.SITE_ORIGIN}/profile/`), provider: order.provider };
  } catch (error) {
    console.error({ message: "billing portal failed", provider: order.provider, error: describeError(error) });
    throw new AppError("service_paused", "Chưa mở được trang quản lý thuê bao. Hãy thử lại.");
  }
}
