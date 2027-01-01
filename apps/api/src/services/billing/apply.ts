import { and, desc, eq, gt, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import {
  billingAdjustments,
  billingCheckouts,
  billingFeeRevisions,
  billingIssues,
  billingOrders,
  billingPeriods,
  billingSubscriptions,
} from "../../db/schema/index.ts";
import { isUniqueViolation } from "../../lib/errors.ts";
import { guard, writeConsistently } from "../ledger.ts";
import { requireLedger, runBatch, type Statement } from "./ledger.ts";
import { owedNotice } from "./owed.ts";
import { waitingHolds } from "./pending.ts";
import { orderKey, stamp, subscriptionKey } from "./providers/keys.ts";
import { providerName } from "./providers/modules.ts";
import {
  type Change,
  DISPUTE_LOST,
  DISPUTE_OPEN,
  type EmbeddedSubscription,
  type ProviderCheckout,
  type ProviderDispute,
  type ProviderOrder,
  type ProviderRefund,
  type ProviderSubscription,
  type Scope,
} from "./providers/types.ts";

/*
 * Áp trạng thái từ cổng thanh toán vào sổ. Webhook và đối soát dùng chung các hàm này, nên một đơn cho cùng kết quả
 * dù đến bằng đường nào, đến mấy lần hay theo thứ tự nào. Mọi hàm ở đây chạy lại đều an toàn.
 */

type Order = typeof billingOrders.$inferSelect;
type Checkout = typeof billingCheckouts.$inferSelect;

/** Chưa đủ dữ liệu để áp (ví dụ hoàn tiền đến trước đơn). `needs` là mục phải hỏi cổng trước khi thử lại. */
export class NotReady extends Error {
  constructor(
    message: string,
    readonly needs: { resource: "order" | "subscription"; id: string },
  ) {
    super(message);
  }
}

type Issue = Pick<typeof billingIssues.$inferInsert, "key" | "kind" | "message" | "appId" | "orderId" | "eventId" | "polarId">;
const issueStatement = (db: Db, { environment }: Pick<Scope, "environment">, issue: Issue) =>
  db
    .insert(billingIssues)
    .values({ environment, ...issue })
    .onConflictDoNothing();

export async function openIssue(db: Db, scope: Pick<Scope, "environment">, issue: Issue): Promise<void> {
  await issueStatement(db, scope, issue);
}

/** Nguyên nhân đã tự hết thì đóng việc cần xem, không bắt nhân sự bấm. */
const settleIssue = (db: Db, { environment }: Scope, orderId: string, kind: string, resolution: string, polarId: string) =>
  db
    .update(billingIssues)
    .set({ status: "resolved", resolution, resolvedBy: "system", resolvedAt: new Date() })
    .where(
      and(
        eq(billingIssues.environment, environment),
        eq(billingIssues.orderId, orderId),
        eq(billingIssues.kind, kind),
        eq(billingIssues.polarId, polarId),
        eq(billingIssues.status, "open"),
      ),
    );

const toDate = (value: string | null) => (value === null ? null : new Date(value));

/** Không đoán chủ đơn nếu hai mã phiên trỏ tới hai nơi. Mã trong metadata chỉ dùng để cứu lần ghi dở. */
export async function findCheckout(
  db: Db,
  scope: Scope,
  polarIds: (string | null | undefined)[],
  refs: unknown[],
): Promise<Checkout | null> {
  const ids = polarIds.filter((id): id is string => !!id);
  const own = refs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
  if (!ids.length && !own.length) return null;
  const rows = await db
    .select()
    .from(billingCheckouts)
    .where(
      and(
        eq(billingCheckouts.provider, scope.provider),
        eq(billingCheckouts.environment, scope.environment),
        eq(billingCheckouts.organizationId, scope.organizationId),
        or(
          inArray(billingCheckouts.polarCheckoutId, ids),
          and(ids.length ? isNull(billingCheckouts.polarCheckoutId) : undefined, inArray(billingCheckouts.id, own)),
        ),
      ),
    )
    .limit(2);
  return rows.length === 1 ? (rows[0] ?? null) : null;
}

// ─── Phiên mua ───────────────────────────────────────────────────────────────

const CHECKOUT_STATUS = { open: "open", confirmed: "processing", succeeded: "processing", expired: "expired", failed: "failed" } as const;

/** Đơn này là kết quả của chính phiên mua, không phải lần gia hạn về sau. */
const FIRST_ORDER = ne(billingOrders.billingReason, "subscription_cycle");

/**
 * Chỉ cập nhật trạng thái phiên. Phiên thành công chưa phải bằng chứng đã thu tiền.
 * `askedAt` có khi vừa hỏi thẳng cổng: chỉ lúc đó mới tin một phiên "open" đã quá hạn là không trả tiền được nữa.
 */
export async function applyCheckout(db: Db, scope: Scope, checkout: ProviderCheckout, askedAt?: Date): Promise<void> {
  if (checkout.organization_id !== scope.organizationId) return;
  const known = CHECKOUT_STATUS[checkout.status as keyof typeof CHECKOUT_STATUS];
  if (!known) return;
  const lapsed = known === "open" && askedAt && checkout.expires_at && new Date(checkout.expires_at) <= askedAt;
  const status = lapsed ? "expired" : known;
  const settled = db
    .select({ one: sql`1` })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.checkoutId, billingCheckouts.id),
        inArray(billingOrders.fulfillment, ["granted", "not_granted"]),
        FIRST_ORDER,
      ),
    );
  const modified = stamp(checkout);
  await db
    .update(billingCheckouts)
    .set({ status: sql`CASE WHEN EXISTS ${settled} THEN 'closed' ELSE ${status} END`, polarModifiedAt: modified, updatedAt: new Date() })
    .where(
      and(
        eq(billingCheckouts.environment, scope.environment),
        eq(billingCheckouts.polarCheckoutId, checkout.id),
        inArray(billingCheckouts.status, ["open", "processing"]),
        or(isNull(billingCheckouts.polarModifiedAt), lte(billingCheckouts.polarModifiedAt, modified)),
      ),
    );
}

// ─── Thuê bao ────────────────────────────────────────────────────────────────

/**
 * Ghi trạng thái thuê bao nếu mới hơn bản đang có, rồi chấm dứt các kỳ bị ngừng sớm.
 * Trả về false khi thuê bao không thuộc đúng phiên mua và khách hàng.
 */
export async function applySubscription(
  db: Db,
  scope: Scope,
  subscription: ProviderSubscription | EmbeddedSubscription,
  owner?: Checkout,
): Promise<boolean> {
  const checkout = owner ?? (await findCheckout(db, scope, [subscription.checkout_id], [subscription.metadata["checkout_ref"]]));
  const problem = !checkout
    ? "Không tìm thấy phiên mua của thuê bao này"
    : checkout.kind !== "pro" || checkout.productId !== subscription.product_id
      ? "Thuê bao không đúng sản phẩm Pro của phiên mua"
      : "customer" in subscription &&
          (subscription.customer.organization_id !== scope.organizationId || subscription.customer.external_id !== checkout.userId)
        ? "Thuê bao thuộc về khách hàng khác"
        : null;
  if (problem || !checkout) {
    await openIssue(db, scope, {
      key: `subscription:${subscription.id}`,
      kind: "subscription_mismatch",
      message: problem ?? "",
      appId: checkout?.appId ?? null,
      polarId: subscription.id,
    });
    return false;
  }
  const modified = stamp(subscription);
  const state = {
    polarModifiedAt: modified,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    periodStart: new Date(subscription.current_period_start),
    periodEnd: new Date(subscription.current_period_end),
    endedAt: toDate(subscription.ended_at),
    updatedAt: new Date(),
  };
  return writeConsistently(async () => {
    const current = await findSubscription(db, scope, subscription.id);
    if (current && (current.checkoutId !== checkout.id || current.polarCustomerId !== subscription.customer_id)) {
      await openIssue(db, scope, {
        key: `subscription:${subscription.id}:identity:${modified}`,
        kind: "subscription_mismatch",
        message: `${providerName(scope.provider)} gửi thuê bao này với khách hàng hoặc phiên mua khác bản đã lưu. Bản mới không được áp dụng.`,
        appId: current.appId,
        polarId: subscription.id,
      });
      return false;
    }
    // Sự kiện cũ đến muộn không được kéo trạng thái lùi lại.
    if (current && current.polarModifiedAt > modified) return true;
    const { checks, effects } = await planEnd(db, scope, subscription.id, state.endedAt);
    await runBatch(
      db,
      guard(
        db,
        current
          ? sql`EXISTS (SELECT 1 FROM billing_subscriptions WHERE id=${current.id} AND polarModifiedAt=${current.polarModifiedAt})`
          : sql`NOT EXISTS (SELECT 1 FROM billing_subscriptions WHERE environment=${scope.environment} AND polarSubscriptionId=${subscription.id})`,
      ),
      ...checks,
      db
        .insert(billingSubscriptions)
        .values({
          provider: scope.provider,
          environment: scope.environment,
          organizationId: scope.organizationId,
          polarSubscriptionId: subscription.id,
          polarCustomerId: subscription.customer_id,
          appId: checkout.appId,
          userId: checkout.userId,
          checkoutId: checkout.id,
          offerId: checkout.offerId,
          ...state,
        })
        .onConflictDoUpdate({
          target: [billingSubscriptions.environment, billingSubscriptions.polarSubscriptionId],
          set: state,
        }),
      ...effects,
    );
    return true;
  });
}

const findSubscription = (db: Db, scope: Scope, polarSubscriptionId: string) =>
  db
    .select()
    .from(billingSubscriptions)
    .where(
      and(
        eq(billingSubscriptions.environment, scope.environment),
        eq(billingSubscriptions.organizationId, scope.organizationId),
        eq(billingSubscriptions.polarSubscriptionId, polarSubscriptionId),
      ),
    )
    .get();

/**
 * Thuê bao đã ngừng trước khi hết kỳ thì quyền Pro của kỳ đó dừng đúng lúc cổng ghi nhận; kỳ chưa bắt đầu thì
 * không bao giờ mở. Ghép cùng batch với trạng thái thuê bao, nên không có lúc nào đã biết là ngừng mà lô còn dùng được.
 */
async function planEnd(
  db: Db,
  scope: Scope,
  polarSubscriptionId: string,
  endedAt: Date | null,
): Promise<{ checks: Statement[]; effects: Statement[] }> {
  const ofSubscription = and(
    eq(billingPeriods.environment, scope.environment),
    eq(billingPeriods.polarSubscriptionId, polarSubscriptionId),
  );
  const cutShort = endedAt ? and(isNull(billingPeriods.endedAt), gt(billingPeriods.endsAt, endedAt)) : sql`0`;
  const rows = await db
    .select({
      period: billingPeriods,
      order: billingOrders,
      cut: sql<number>`coalesce(${cutShort}, 0)`,
    })
    .from(billingPeriods)
    .innerJoin(billingOrders, eq(billingOrders.id, billingPeriods.orderId))
    // Lô đang khóa cũng phải tính lại: bản này có thể chính là điều nó đang chờ.
    .where(and(ofSubscription, or(cutShort, eq(billingOrders.lotFrozen, true))));
  const cutIds = rows.filter(({ cut }) => cut).map(({ period }) => period.id);
  // Một kỳ vừa được cấp sau lúc đọc thì tính lại, không bỏ sót.
  const missed = db
    .select({ one: sql`1` })
    .from(billingPeriods)
    .where(and(ofSubscription, cutShort, notInArray(billingPeriods.id, cutIds)));
  const checks: Statement[] = [guard(db, sql`NOT EXISTS ${missed}`)];
  const effects: Statement[] = [];
  const locks = new Map<string, readonly Statement[]>();
  for (const { period, order, cut } of rows) {
    if (!order.appId || !order.userId) continue;
    if (cut && endedAt) {
      const ledger = requireLedger();
      const endsAt = endedAt > period.startsAt ? endedAt : period.startsAt;
      const accountId = await ledger.account(db, order.appId, order.userId);
      effects.push(
        db.update(billingPeriods).set({ endedAt: endsAt }).where(eq(billingPeriods.id, period.id)),
        ...ledger.endPeriod(db, {
          accountId,
          orderKey: orderKey(scope, order.polarOrderId),
          endsAt,
        }),
      );
    }
    const plan = await planReversal(db, scope, order);
    checks.push(...plan.checks);
    effects.push(...plan.effects);
    // Các kỳ của một thuê bao dùng chung ví: chỉ khóa một lần, theo phiên bản đọc sớm nhất.
    if (plan.lock && !locks.has(plan.lock.accountId)) locks.set(plan.lock.accountId, plan.lock.statements);
  }
  // Sau cùng, vì `planReversal` ở trên vẫn đọc thấy thuê bao đang chạy.
  if (endedAt) {
    effects.push(
      db
        .update(billingIssues)
        .set({ status: "resolved", resolution: "Thuê bao đã ngừng", resolvedBy: "system", resolvedAt: new Date() })
        .where(
          and(
            eq(billingIssues.environment, scope.environment),
            eq(billingIssues.kind, "refunded_subscription_active"),
            eq(billingIssues.status, "open"),
            inArray(
              billingIssues.orderId,
              db
                .select({ id: billingOrders.id })
                .from(billingOrders)
                .where(
                  and(
                    eq(billingOrders.environment, scope.environment),
                    eq(billingOrders.organizationId, scope.organizationId),
                    eq(billingOrders.polarSubscriptionId, polarSubscriptionId),
                  ),
                ),
            ),
          ),
        ),
    );
  }
  return { checks: [...checks, ...[...locks.values()].flat()], effects };
}

// ─── Đơn ─────────────────────────────────────────────────────────────────────

/** Kỳ được thanh toán nằm ở dòng của đơn. Kỳ hiện tại của thuê bao có thể đã sang tháng khác khi đơn đến muộn. */
function paidPeriod(order: ProviderOrder): { startsAt: Date; endsAt: Date } | null {
  const items = order.items.filter((item) => !item.proration && item.start_timestamp && item.end_timestamp);
  const [item] = items;
  if (items.length !== 1 || !item?.start_timestamp || !item.end_timestamp) return null;
  const period = { startsAt: new Date(item.start_timestamp), endsAt: new Date(item.end_timestamp) };
  return period.startsAt < period.endsAt ? period : null;
}

const ownSubscription = ({ subscription, subscription_id, customer_id }: ProviderOrder) =>
  subscription?.id === subscription_id && subscription?.customer_id === customer_id;

/** So đơn với phiên đã chép giá lúc mua. Trả về lý do đầu tiên không khớp. */
function mismatch(order: ProviderOrder, checkout: Checkout, scope: Scope): string | null {
  if (checkout.organizationId !== scope.organizationId) return "Đơn thuộc tổ chức khác với phiên mua";
  if (order.customer.external_id !== checkout.userId) return "Đơn thuộc về khách hàng khác với người mở phiên mua";
  if (order.product_id !== checkout.productId) return "Sản phẩm trên đơn không đúng với phiên mua";
  if (order.currency !== "usd") return `Đơn tính bằng ${order.currency}, không phải USD`;
  if (order.net_amount !== order.subtotal_amount - order.discount_amount || order.net_amount <= 0)
    return "Tiền sau giảm giá trên đơn không hợp lệ";

  if (checkout.kind === "pro") {
    if (!["subscription_create", "subscription_cycle"].includes(order.billing_reason))
      return `Không tự cấp Pro cho đơn loại ${order.billing_reason}`;
    if (!order.subscription_id) return "Đơn Pro không gắn với thuê bao";
    if (order.subscription && !ownSubscription(order)) return "Thuê bao kèm theo đơn không phải thuê bao của đơn này";
    if (order.subtotal_amount !== checkout.unitPriceCents)
      return `Giá trên đơn là ${order.subtotal_amount} cent, phiên mua là ${checkout.unitPriceCents} cent`;
    if (!paidPeriod(order)) return "Đơn Pro không ghi rõ kỳ đã thanh toán";
    return null;
  }
  if (order.billing_reason !== "purchase" || order.subscription_id) return `Không tự nạp credit cho đơn loại ${order.billing_reason}`;
  const { units } = order;
  if (!units || units < (checkout.minUnits ?? 1) || units > (checkout.maxUnits ?? 0))
    return `Số đơn vị trên đơn (${units ?? 0}) nằm ngoài mức của phiên mua`;
  if (order.subtotal_amount !== units * checkout.unitPriceCents) return "Giá trên đơn không khớp với số đơn vị";
  return null;
}

export async function applyOrder(db: Db, scope: Scope, order: ProviderOrder, seenAt = new Date()): Promise<void> {
  const checkout = await recordOrder(db, scope, order, seenAt);
  if (checkout !== undefined && order.paid) await fulfill(db, scope, order, checkout);
}

/** Ghi bản này của đơn. Trả về phiên mua của đơn (null nếu không rõ), hoặc undefined khi bản này không được nhận. */
async function recordOrder(db: Db, scope: Scope, order: ProviderOrder, seenAt: Date): Promise<Checkout | null | undefined> {
  if (order.customer.organization_id !== scope.organizationId) {
    await openIssue(db, scope, {
      key: `order:${order.id}:organization`,
      kind: "wrong_organization",
      message: `Đơn thuộc tài khoản ${providerName(scope.provider)} khác`,
      polarId: order.id,
    });
    return undefined;
  }
  const checkout = await findCheckout(
    db,
    scope,
    [order.checkout_id, order.subscription?.checkout_id],
    [order.metadata["checkout_ref"], order.subscription?.metadata["checkout_ref"]],
  );
  const modified = stamp(order);
  const feeCents = order.platform_fee_amount;
  const state = {
    polarModifiedAt: modified,
    status: order.status,
    paid: order.paid,
    units: order.units ?? null,
    subtotalCents: order.subtotal_amount,
    discountCents: order.discount_amount,
    netCents: order.net_amount,
    taxCents: order.tax_amount,
    totalCents: order.total_amount,
    refundedCents: order.refunded_amount,
    refundedTaxCents: order.refunded_tax_amount,
    updatedAt: new Date(),
  };
  // Đơn đã cấp cho người này mà cổng lại báo khách khác thì không được ghi đè.
  const foreign = !!checkout && order.customer.external_id !== checkout.userId;
  const owner = checkout && {
    appId: checkout.appId,
    userId: checkout.userId,
    checkoutId: checkout.id,
    offerId: checkout.offerId,
    kind: checkout.kind,
  };
  const acceptable = and(
    eq(billingOrders.organizationId, scope.organizationId),
    or(isNull(billingOrders.checkoutId), checkout ? eq(billingOrders.checkoutId, checkout.id) : undefined),
    eq(billingOrders.polarCustomerId, order.customer_id),
    sql`${billingOrders.polarSubscriptionId} IS ${order.subscription_id}`,
    sql`${billingOrders.productId} IS ${order.product_id}`,
    foreign ? ne(billingOrders.fulfillment, "granted") : undefined,
    lte(billingOrders.polarModifiedAt, modified),
  );
  const byPolarId = and(eq(billingOrders.environment, scope.environment), eq(billingOrders.polarOrderId, order.id));
  const id = await writeConsistently(async () => {
    const known = await db
      .select({ accepted: sql<number>`coalesce(${acceptable}, 0)` })
      .from(billingOrders)
      .where(byPolarId)
      .get();
    if (known && !known.accepted) {
      await rejectOrder(db, scope, order, checkout, foreign);
      return null;
    }
    // Thuê bao trước, đơn sau: lúc cấp và lúc hoàn phải biết thuê bao đã bị ngừng hay chưa.
    if (order.subscription && checkout?.kind === "pro" && !foreign && ownSubscription(order)) {
      await applySubscription(db, scope, order.subscription, checkout);
    }
    // Đọc sau khi áp thuê bao, vì việc đó có thể vừa đổi khóa của chính lô này.
    const row = await db.select().from(billingOrders).where(byPolarId).get();
    // Số tiền đã hoàn và việc thu hồi được ghi cùng nhau, nên không có lúc nào đơn đã hoàn mà credit còn dùng được.
    const reversal: Reversal = row
      ? await planReversal(db, scope, row, {
          refundedCents: order.refunded_amount,
          netCents: order.net_amount,
        })
      : {
          checks: [
            guard(
              db,
              sql`NOT EXISTS ${db
                .select({ one: sql`1` })
                .from(billingOrders)
                .where(byPolarId)}`,
            ),
          ],
          effects: [],
        };
    const orderId = row?.id ?? crypto.randomUUID();
    await runBatch(
      db,
      ...reversal.checks,
      ...(reversal.lock?.statements ?? []),
      db
        .insert(billingOrders)
        .values({
          id: orderId,
          provider: scope.provider,
          environment: scope.environment,
          organizationId: scope.organizationId,
          polarOrderId: order.id,
          polarSubscriptionId: order.subscription_id,
          polarCustomerId: order.customer_id,
          productId: order.product_id,
          billingReason: order.billing_reason,
          currency: order.currency,
          polarCreatedAt: new Date(order.created_at),
          feeCents,
          ...owner,
          ...state,
          paidAt: order.paid ? seenAt : null,
        })
        .onConflictDoUpdate({
          target: [billingOrders.environment, billingOrders.polarOrderId],
          set: {
            ...state,
            ...owner,
            // Bản mới không có phí thì giữ số đã biết, không quay về "chưa rõ".
            feeCents: sql`coalesce(${feeCents}, ${billingOrders.feeCents})`,
            paidAt: sql`coalesce(${billingOrders.paidAt}, ${order.paid ? seenAt.getTime() : null})`,
          },
          setWhere: acceptable,
        }),
      guard(db, sql`changes() = 1`),
      ...reversal.effects,
    );
    return orderId;
  });
  if (!id) return undefined;

  if (feeCents !== null) {
    const previous = await db
      .select({ feeCents: billingFeeRevisions.feeCents })
      .from(billingFeeRevisions)
      .where(and(eq(billingFeeRevisions.orderId, id), lte(billingFeeRevisions.polarModifiedAt, modified)))
      .orderBy(desc(billingFeeRevisions.polarModifiedAt))
      .limit(1)
      .get();
    if (previous?.feeCents !== feeCents) {
      await db.insert(billingFeeRevisions).values({ orderId: id, polarModifiedAt: modified, feeCents }).onConflictDoNothing();
    }
  }
  return checkout;
}

/** Bản này không được ghi. Bản cũ đến muộn thì bỏ qua; bản đổi chủ thì khóa đơn lại cho nhân sự xem. */
async function rejectOrder(db: Db, scope: Scope, order: ProviderOrder, checkout: Checkout | null, foreign: boolean): Promise<void> {
  const row = await db
    .select()
    .from(billingOrders)
    .where(and(eq(billingOrders.environment, scope.environment), eq(billingOrders.polarOrderId, order.id)))
    .get();
  if (!row) throw new Error("billing order missing after insert");
  if (row.organizationId !== scope.organizationId) return;
  const changed =
    row.polarCustomerId !== order.customer_id ||
    row.polarSubscriptionId !== order.subscription_id ||
    row.productId !== order.product_id ||
    (row.checkoutId !== null && row.checkoutId !== checkout?.id) ||
    (foreign && row.fulfillment === "granted");
  if (!changed) return;
  await db.batch([
    issueStatement(db, scope, {
      // Theo từng phiên bản: nhân sự đã bỏ qua lần trước thì lần đổi mới vẫn phải khóa lại.
      key: `order:${order.id}:identity:${stamp(order)}`,
      kind: IDENTITY_CONFLICT,
      message: `${providerName(scope.provider)} gửi đơn này với khách hàng, thuê bao, sản phẩm hoặc phiên mua khác bản đã lưu. Đối chiếu trên trang của cổng.`,
      appId: row.appId,
      orderId: row.id,
      polarId: order.id,
    }),
    db
      .update(billingOrders)
      .set({ fulfillment: "review", updatedAt: new Date() })
      .where(and(eq(billingOrders.id, row.id), eq(billingOrders.fulfillment, "waiting"))),
  ]);
}

/** Đơn có hai bản trái nhau về chủ sở hữu. Còn mở thì không cấp và không mở trang quản lý từ đơn đó. */
const IDENTITY_CONFLICT = "identity_conflict";
export const inIdentityConflict = sql`EXISTS (SELECT 1 FROM billing_issues WHERE billing_issues.orderId = ${billingOrders.id}
  AND billing_issues.kind = ${IDENTITY_CONFLICT} AND billing_issues.status = 'open')`;

/** Dấu vết của mọi lần hoàn và tranh chấp đã lưu của đơn, để biết có gì đổi giữa lúc đọc và lúc ghi. */
const adjustmentsMark = (orderId: string) =>
  sql`(SELECT coalesce(group_concat(mark), '') FROM (SELECT kind || polarId || status || polarModifiedAt || amountCents AS mark
    FROM billing_adjustments WHERE orderId = ${orderId} ORDER BY kind, polarId))`;

/** Mọi lần hoàn và tranh chấp của đơn, kèm điều kiện làm hỏng batch nếu có gì đổi từ lúc đọc. */
async function readAdjustments(db: Db, orderId: string) {
  // Đọc dấu vết trước các dòng: có thay đổi ở giữa thì điều kiện hỏng, không bị bỏ sót.
  const [marked] = await db.select({ value: sql<string>`${adjustmentsMark(orderId)}` }).from(billingOrders).where(eq(billingOrders.id, orderId));
  const rows = await db.select().from(billingAdjustments).where(eq(billingAdjustments.orderId, orderId));
  return { rows, unchanged: guard(db, sql`${adjustmentsMark(orderId)} = ${marked?.value ?? ""}`) };
}

/**
 * Quyết định đúng một lần cho một đơn đã thu: cấp, không cấp vì đã hoàn hết, hoặc chuyển nhân sự.
 * Mọi điều kiện đã đọc được kiểm tra lại trong chính giao dịch ghi; có gì đổi thì đọc lại từ đầu.
 */
function fulfill(db: Db, scope: Scope, order: ProviderOrder, checkout: Checkout | null): Promise<void> {
  return writeConsistently(() => decide(db, scope, order, checkout));
}

async function decide(db: Db, scope: Scope, order: ProviderOrder, checkout: Checkout | null): Promise<void> {
  const modified = stamp(order);
  // Bản mới hơn đã đến thì bản đó tự quyết định; đơn đã có kết quả thì không đổi nữa.
  const undecided = and(
    eq(billingOrders.environment, scope.environment),
    eq(billingOrders.organizationId, scope.organizationId),
    eq(billingOrders.polarOrderId, order.id),
    eq(billingOrders.polarModifiedAt, modified),
    eq(billingOrders.polarCustomerId, order.customer_id),
    checkout ? eq(billingOrders.checkoutId, checkout.id) : isNull(billingOrders.checkoutId),
    eq(billingOrders.paid, true),
    inArray(billingOrders.fulfillment, ["waiting", "review"]),
    sql`NOT ${inIdentityConflict}`,
  );
  const row = await db.select().from(billingOrders).where(undecided).get();
  if (!row) return;
  const stillUndecided = guard(db, sql`EXISTS ${db.select({ one: sql`1` }).from(billingOrders).where(undecided)}`);

  const issue = (kind: string, message: string): Issue => ({
    key: `order:${order.id}:${kind}`,
    kind,
    message,
    appId: checkout?.appId ?? null,
    orderId: row.id,
    polarId: order.id,
  });
  const review = async (kind: string, message: string) => {
    await db.batch([
      stillUndecided,
      db.update(billingOrders).set({ fulfillment: "review", updatedAt: new Date() }).where(eq(billingOrders.id, row.id)),
      issueStatement(db, scope, issue(kind, message)),
    ]);
  };
  if (!checkout) return review("unknown_checkout", "Đơn đã thu nhưng không đến từ phiên mua nào của hệ thống");
  const problem = mismatch(order, checkout, scope);
  if (problem) return review("order_mismatch", problem);

  const period = checkout.kind === "pro" ? paidPeriod(order) : null;
  let subscription: typeof billingSubscriptions.$inferSelect | undefined;
  if (period && order.subscription_id) {
    subscription = await findSubscription(db, scope, order.subscription_id);
    // Không đoán: thuê bao có thể đã bị ngừng ngay, cấp trọn kỳ lúc này là trả lại quyền đã thu.
    if (!subscription) throw new NotReady("Chưa biết trạng thái thuê bao của đơn", { resource: "subscription", id: order.subscription_id });
    if (subscription.checkoutId !== checkout.id || subscription.polarCustomerId !== order.customer_id)
      return review("order_mismatch", "Thuê bao của đơn thuộc về phiên mua hoặc khách hàng khác");
  }

  const { rows: adjustments, unchanged: sameAdjustments } = await readAdjustments(db, row.id);
  const returned = returnedCents(row, adjustments);
  const unchanged = [
    stillUndecided,
    sameAdjustments,
    ...(subscription
      ? [
          guard(
            db,
            sql`EXISTS (SELECT 1 FROM billing_subscriptions WHERE id=${subscription.id} AND polarModifiedAt=${subscription.polarModifiedAt})`,
          ),
        ]
      : []),
  ] as const;
  // Phiên mua có kết quả rồi, kể cả khi không cấp, thì không được khóa lần mua sau.
  const closeCheckout =
    order.billing_reason === "subscription_cycle"
      ? []
      : [db.update(billingCheckouts).set({ status: "closed", updatedAt: new Date() }).where(eq(billingCheckouts.id, checkout.id))];

  // Đã hoàn hết trước khi kịp cấp thì không cấp nữa, thay vì cấp rồi thu hồi.
  if (returned >= order.net_amount) {
    await db.batch([
      ...unchanged,
      db.update(billingOrders).set({ fulfillment: "not_granted", updatedAt: new Date() }).where(eq(billingOrders.id, row.id)),
      ...closeCheckout,
    ]);
    return;
  }

  const ledger = requireLedger();
  const accountId = await ledger.account(db, checkout.appId, checkout.userId);
  const key = orderKey(scope, order.id);
  const credits = checkout.kind === "pro" ? checkout.unitCredits : (order.units ?? 0) * checkout.unitCredits;
  // Phần đã hoàn và tranh chấp biết trước phải có hiệu lực ngay khi lô xuất hiện.
  const reversed = creditsToReverse(credits, returned, order.net_amount);
  const waiting = await waitingHolds(db, scope, ledger, row);
  const frozen = !!ledger.freeze && isDisputed(adjustments);
  const statements: Statement[] = [];
  if (period && order.subscription_id) {
    const cut = subscription?.endedAt && subscription.endedAt < period.endsAt ? subscription.endedAt : null;
    const endedAt = cut && cut < period.startsAt ? period.startsAt : cut;
    statements.push(
      db
        .insert(billingPeriods)
        .values({ environment: scope.environment, polarSubscriptionId: order.subscription_id, orderId: row.id, ...period, endedAt }),
    );
    if (endedAt) statements.push(...ledger.endPeriod(db, { accountId, orderKey: key, endsAt: endedAt }));
    if (cut && cut <= period.startsAt) {
      statements.push(
        issueStatement(
          db,
          scope,
          issue("paid_after_end", "Khách đã trả tiền cho một kỳ bắt đầu sau khi thuê bao ngừng. Kỳ này không mở quyền; xem xét hoàn tiền."),
        ),
      );
    }
  }
  if (reversed > 0) statements.push(...ledger.reverse(db, { accountId, orderKey: key, adjustmentKey: `${key}:adj:0`, amount: reversed }));
  if (frozen) statements.push(...(ledger.freeze?.(db, { accountId, orderKey: key, frozen }) ?? []));
  try {
    await db.batch([
      ...unchanged,
      waiting.unchanged,
      db
        .update(billingOrders)
        .set({
          fulfillment: "granted",
          credits,
          reversalTarget: reversed,
          reversedCredits: reversed,
          lotFrozen: frozen,
          periodStart: period?.startsAt ?? null,
          periodEnd: period?.endsAt ?? null,
          grantedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(billingOrders.id, row.id)),
      ...closeCheckout,
      ...ledger.grant(db, {
        accountId,
        orderKey: key,
        amount: credits,
        valueCents: order.net_amount,
        offerVersion: checkout.offerId,
        kind: checkout.kind,
        ...(period &&
          order.subscription_id && {
            period: {
              subscriptionKey: subscriptionKey(scope, order.subscription_id),
              ...period,
            },
          }),
      }),
      ...statements,
      ...waiting.hold,
    ]);
  } catch (error) {
    if (!isUniqueViolation(error) || !period) throw error;
    await review("duplicate_period", "Kỳ này của thuê bao đã được cấp bởi một đơn khác");
  }
}

// ─── Hoàn tiền và tranh chấp ─────────────────────────────────────────────────

async function requireOrder(db: Db, { environment, organizationId }: Scope, polarOrderId: string): Promise<Order> {
  const row = await db
    .select()
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.environment, environment),
        eq(billingOrders.organizationId, organizationId),
        eq(billingOrders.polarOrderId, polarOrderId),
      ),
    )
    .get();
  if (!row) throw new NotReady("Chưa nhận được đơn gốc", { resource: "order", id: polarOrderId });
  return row;
}

/**
 * Ghi một lần hoàn hoặc tranh chấp cùng với hậu quả của nó lên ví, trong một giao dịch.
 * Worker chết lúc nào thì cũng hoặc chưa ghi gì, hoặc credit đã bị thu hồi hay đóng băng.
 */
function saveAdjustment(
  db: Db,
  scope: Scope,
  polarOrderId: string,
  kind: "refund" | "dispute",
  value: ProviderRefund | ProviderDispute,
  polarDisputeId: string | null,
): Promise<void> {
  const modified = stamp(value);
  const state = {
    polarModifiedAt: modified,
    status: value.status,
    reason: value.reason ?? null,
    amountCents: value.amount,
    taxCents: value.tax_amount,
    // Cổng không báo phí thì giữ số nhân sự đã nhập.
    ...(value.fee_amount != null && { feeCents: value.fee_amount }),
    polarDisputeId,
    updatedAt: new Date(),
  };
  return writeConsistently(async () => {
    const order = await requireOrder(db, scope, polarOrderId);
    const saved = await db
      .select({ orderId: billingAdjustments.orderId, polarModifiedAt: billingAdjustments.polarModifiedAt })
      .from(billingAdjustments)
      .where(
        and(
          eq(billingAdjustments.environment, scope.environment),
          eq(billingAdjustments.kind, kind),
          eq(billingAdjustments.polarId, value.id),
        ),
      )
      .get();
    // Bản cũ đến muộn không được đổi gì, kể cả việc cần xem của tranh chấp.
    if (saved && (saved.orderId !== order.id || saved.polarModifiedAt > modified)) return;
    const { checks, lock, effects } = await planReversal(db, scope, order, {
      adjustment: { kind, polarId: value.id, ...state },
    });
    await runBatch(
      db,
      ...checks,
      ...(lock?.statements ?? []),
      db
        .insert(billingAdjustments)
        .values({
          environment: scope.environment,
          kind,
          polarId: value.id,
          orderId: order.id,
          ...state,
        })
        .onConflictDoUpdate({
          target: [billingAdjustments.environment, billingAdjustments.kind, billingAdjustments.polarId],
          set: state,
          setWhere: and(eq(billingAdjustments.orderId, order.id), lte(billingAdjustments.polarModifiedAt, modified)),
        }),
      guard(db, sql`changes() = 1`),
      ...effects,
      ...(kind === "dispute" ? [disputeIssue(db, scope, order, value)] : []),
    );
  });
}

const disputeIssue = (db: Db, scope: Scope, order: Order, { id, status }: Pick<ProviderDispute, "id" | "status">) =>
  DISPUTE_OPEN.has(status)
    ? issueStatement(db, scope, {
        key: `dispute:${id}:open`,
        kind: "dispute_open",
        message: `Khách đang tranh chấp khoản thanh toán này. Trả lời trong trang Disputes của ${providerName(scope.provider)}.`,
        appId: order.appId,
        orderId: order.id,
        polarId: id,
      })
    : settleIssue(db, scope, order.id, "dispute_open", `Tranh chấp đã kết thúc: ${status}`, id);

export async function applyRefund(db: Db, scope: Scope, refund: ProviderRefund): Promise<void> {
  if (refund.organization_id !== scope.organizationId) return;
  await saveAdjustment(db, scope, refund.order_id, "refund", refund, refund.dispute?.id ?? null);
}

export async function applyDispute(db: Db, scope: Scope, dispute: ProviderDispute): Promise<void> {
  if (dispute.customer.organization_id !== scope.organizationId) return;
  await saveAdjustment(db, scope, dispute.order_id, "dispute", dispute, dispute.id);
}

const isDisputed = (adjustments: Adjustment[]) => adjustments.some((row) => row.kind === "dispute" && DISPUTE_OPEN.has(row.status));

type Adjustment = Pick<typeof billingAdjustments.$inferSelect, "kind" | "polarId" | "polarDisputeId" | "status" | "amountCents">;

/** Tổng tiền khách đã lấy lại, chưa gồm thuế. Lần hoàn do tranh chấp sinh ra chỉ tính một lần. */
export function returnedCents(order: Pick<Order, "netCents" | "refundedCents">, adjustments: Adjustment[]): number {
  const lost = new Map<string, number>();
  for (const row of adjustments) if (row.kind === "dispute" && DISPUTE_LOST.has(row.status)) lost.set(row.polarId, row.amountCents);
  const linked = new Map<string, number>();
  let refunds = 0;
  for (const row of adjustments) {
    if (row.kind !== "refund" || row.status !== "succeeded") continue;
    if (row.polarDisputeId && lost.has(row.polarDisputeId)) {
      linked.set(row.polarDisputeId, (linked.get(row.polarDisputeId) ?? 0) + row.amountCents);
    } else refunds += row.amountCents;
  }
  let total = refunds;
  for (const [id, amount] of lost) total += Math.max(amount, linked.get(id) ?? 0);
  return Math.min(order.netCents, Math.max(total, order.refundedCents));
}

/** Hoàn hết tiền thì thu hồi hết. Hoàn một phần thì làm tròn xuống, có lợi cho khách. */
export function creditsToReverse(credits: number, returned: number, netCents: number): number {
  if (netCents <= 0 || returned <= 0) return 0;
  if (returned >= netCents) return credits;
  return Number((BigInt(credits) * BigInt(returned)) / BigInt(netCents));
}

/** Tính lại từ những gì đã lưu. Mọi thay đổi mới đã tự kéo theo việc này trong giao dịch của nó. */
export function syncReversal(db: Db, scope: Scope, orderId: string): Promise<void> {
  return writeConsistently(async () => {
    const order = await db.select().from(billingOrders).where(eq(billingOrders.id, orderId)).get();
    if (!order) return;
    const { checks, lock, effects } = await planReversal(db, scope, order);
    if (effects.length) await runBatch(db, ...checks, ...(lock?.statements ?? []), ...effects);
  });
}

interface Reversal {
  checks: [Statement, ...Statement[]];
  /** Đặt sau mọi `checks`: nó đổi phiên bản ví, nên mỗi ví chỉ được khóa một lần trong một batch. */
  lock?: { accountId: string; statements: readonly Statement[] };
  effects: Statement[];
}

/** Thay đổi sắp được ghi trong cùng giao dịch, nên chưa có trong D1 lúc tính. */
interface Pending {
  refundedCents?: number;
  netCents?: number;
  adjustment?: Adjustment;
}

/**
 * Các câu lệnh đưa phần credit đã thu hồi về đúng với số tiền đã hoàn, và khóa lô đang tranh chấp.
 * Chỉ lấy phần chưa dùng của chính lô đó; phần đã tiêu hoặc đang giữ chuyển cho nhân sự, không trừ sang
 * lô khác và không làm ví âm. `checks` đứng đầu batch: đơn, lần hoàn hoặc ví đổi từ lúc đọc thì tính lại.
 */
async function planReversal(
  db: Db,
  scope: Scope,
  row: Order,
  { adjustment, ...change }: Pending = {},
): Promise<Reversal> {
  const order = { ...row, ...change };
  const { rows, unchanged } = await readAdjustments(db, row.id);
  const checks: Reversal["checks"] = [
    guard(
      db,
      sql`EXISTS (SELECT 1 FROM billing_orders WHERE id=${row.id} AND fulfillment=${row.fulfillment}
        AND polarModifiedAt=${row.polarModifiedAt} AND refundedCents=${row.refundedCents} AND reversalTarget=${row.reversalTarget}
        AND reversedCredits=${row.reversedCredits} AND lotFrozen=${row.lotFrozen ? 1 : 0})`,
    ),
    unchanged,
  ];
  // Chưa cấp thì chưa có lô; giao dịch cấp sẽ tự đọc lần hoàn này.
  if (order.fulfillment !== "granted" || !order.appId || !order.userId) return { checks, effects: [] };

  const adjustments: Adjustment[] = adjustment
    ? [...rows.filter(({ kind, polarId }) => kind !== adjustment.kind || polarId !== adjustment.polarId), adjustment]
    : rows;
  const target = creditsToReverse(order.credits, returnedCents(order, adjustments), order.netCents);
  const disputed = isDisputed(adjustments);
  const ledger = requireLedger();
  // Mở khóa theo tranh chấp trước, rồi khóa lại nếu còn sự kiện khác đang chờ lấy lại lô này.
  const waiting = await waitingHolds(db, scope, ledger, order);
  checks.push(waiting.unchanged);
  if (target === order.reversalTarget && target <= order.reversedCredits && disputed === order.lotFrozen && !waiting.hold.length)
    return { checks, effects: [] };

  const accountId = await ledger.account(db, order.appId, order.userId);
  const key = orderKey(scope, order.polarOrderId);
  // Khóa ví trước khi đọc lô: một job trả credit về giữa chừng thì phải tính lại, không bỏ sót phần đó.
  const lock = { accountId, statements: await ledger.lock(db, accountId) };
  const lot = await ledger.lot(db, accountId, key);
  if (!lot) throw new Error("paid lot missing for a granted order");

  const effects: Statement[] = [];
  const owed = Math.max(0, target - order.reversedCredits);
  const amount = Math.min(owed, lot.remaining);
  const freeze = ledger.freeze && disputed !== order.lotFrozen ? ledger.freeze(db, { accountId, orderKey: key, frozen: disputed }) : null;
  if (amount > 0 || freeze || target !== order.reversalTarget) {
    effects.push(
      db
        .update(billingOrders)
        .set({
          reversalTarget: target,
          reversedCredits: order.reversedCredits + amount,
          ...(freeze && { lotFrozen: disputed }),
          updatedAt: new Date(),
        })
        .where(eq(billingOrders.id, order.id)),
      // Mã gắn với số đã thu hồi trước đó, nên cùng một phần không thể thu hai lần.
      ...(amount > 0
        ? ledger.reverse(db, { accountId, orderKey: key, adjustmentKey: `${key}:adj:${order.reversedCredits}`, amount })
        : []),
      ...(freeze ?? []),
    );
  }

  const issue = { appId: order.appId, orderId: order.id, polarId: order.polarOrderId };
  effects.push(...owedNotice(db, order, target, order.reversedCredits + amount, lot));
  if (target < order.reversedCredits) {
    effects.push(
      issueStatement(db, scope, {
        ...issue,
        key: `order:${order.polarOrderId}:over_reversed:${target}`,
        kind: "refund_undone",
        message: `Lần hoàn tiền đã bị hủy sau khi thu hồi. Đã thu hồi dư ${order.reversedCredits - target} credit`,
      }),
    );
  }
  if (order.kind === "pro" && target === order.credits && order.polarSubscriptionId) {
    const subscription = await findSubscription(db, scope, order.polarSubscriptionId);
    if (!subscription?.endedAt) {
      // Thuê bao có thể vừa kết thúc đúng hạn mà không đổi ví. Kiểm tra lại ngay trong batch hoàn tiền.
      checks.push(
        guard(
          db,
          sql`NOT EXISTS (SELECT 1 FROM billing_subscriptions WHERE environment=${scope.environment}
            AND organizationId=${scope.organizationId} AND polarSubscriptionId=${order.polarSubscriptionId} AND endedAt IS NOT NULL)`,
        ),
      );
      effects.push(
        db
          .insert(billingIssues)
          .values({
            ...issue,
            environment: scope.environment,
            key: `order:${order.polarOrderId}:subscription_active`,
            kind: "refunded_subscription_active",
            message: `Đã hoàn hết tiền kỳ Pro nhưng thuê bao vẫn chạy. Hủy trên ${providerName(scope.provider)} nếu muốn dừng quyền.`,
          })
          .onConflictDoUpdate({
            target: [billingIssues.environment, billingIssues.key],
            set: { status: "open", resolution: null, resolvedBy: null, resolvedAt: null },
            // Khi cổng sửa lại số tiền hoàn, chỉ mở lại lời nhắc do hệ thống đóng.
            setWhere: eq(billingIssues.resolvedBy, "system"),
          }),
      );
    }
  } else if (order.kind === "pro" && order.reversalTarget === order.credits && target < order.credits) {
    effects.push(settleIssue(db, scope, order.id, "refunded_subscription_active", "Đơn không còn được hoàn toàn bộ", order.polarOrderId));
  }
  effects.push(...waiting.hold);
  return { checks, lock, effects };
}

/** Áp một thay đổi vừa đọc từ cổng. */
export async function applyChange(db: Db, scope: Scope, change: Change, seenAt: Date): Promise<void> {
  switch (change.resource) {
    case "order":
      return applyOrder(db, scope, change.value, seenAt);
    case "subscription":
      await applySubscription(db, scope, change.value);
      return;
    case "checkout":
      return applyCheckout(db, scope, change.value);
    case "refund":
      return applyRefund(db, scope, change.value);
    case "dispute":
      return applyDispute(db, scope, change.value);
  }
}
