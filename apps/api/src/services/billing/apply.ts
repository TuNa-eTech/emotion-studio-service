import { and, desc, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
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
import { requireLedger, runBatch, type Statement } from "./ledger.ts";
import type { EmbeddedSubscription, PolarCheckout, PolarDispute, PolarOrder, PolarRefund, PolarSubscription } from "./payloads.ts";
import { orderKey, type Scope, stamp, subscriptionKey } from "./polar.ts";

/*
 * Áp trạng thái từ Polar vào sổ. Webhook và đối soát dùng chung các hàm này, nên một đơn cho cùng kết quả
 * dù đến bằng đường nào, đến mấy lần hay theo thứ tự nào. Mọi hàm ở đây chạy lại đều an toàn.
 */

type Order = typeof billingOrders.$inferSelect;
type Checkout = typeof billingCheckouts.$inferSelect;

/** Chưa đủ dữ liệu để áp (ví dụ hoàn tiền đến trước đơn). Giữ sự kiện và thử lại sau. */
export class NotReady extends Error {}

export async function openIssue(
  db: Db,
  { environment }: Pick<Scope, "environment">,
  issue: { key: string; kind: string; message: string; appId?: string | null; orderId?: string; eventId?: string; polarId?: string },
): Promise<void> {
  await db
    .insert(billingIssues)
    .values({ environment, ...issue })
    .onConflictDoNothing();
}

/** Nguyên nhân đã tự hết thì đóng việc cần xem, không bắt nhân sự bấm. */
const settleIssue = (db: Db, { environment }: Scope, orderId: string, kind: string, resolution: string) =>
  db
    .update(billingIssues)
    .set({ status: "resolved", resolution, resolvedBy: "system", resolvedAt: new Date() })
    .where(
      and(
        eq(billingIssues.environment, environment),
        eq(billingIssues.orderId, orderId),
        eq(billingIssues.kind, kind),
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

/** Chỉ cập nhật trạng thái hiển thị. Phiên thành công chưa phải bằng chứng đã thu tiền. */
export async function applyCheckout(db: Db, scope: Scope, checkout: PolarCheckout): Promise<void> {
  if (checkout.organization_id !== scope.organizationId) return;
  const status = CHECKOUT_STATUS[checkout.status as keyof typeof CHECKOUT_STATUS];
  if (!status) return;
  const modified = stamp(checkout);
  await db
    .update(billingCheckouts)
    .set({ status, polarModifiedAt: modified, updatedAt: new Date() })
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

/** Ghi trạng thái thuê bao nếu mới hơn bản đang có, rồi chấm dứt các kỳ bị ngừng sớm. */
export async function applySubscription(
  db: Db,
  scope: Scope,
  subscription: PolarSubscription | EmbeddedSubscription,
  owner?: Checkout,
): Promise<void> {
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
    return;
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
  await db
    .insert(billingSubscriptions)
    .values({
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
      // Sự kiện cũ đến muộn không được kéo trạng thái lùi lại.
      setWhere: and(eq(billingSubscriptions.checkoutId, checkout.id), lte(billingSubscriptions.polarModifiedAt, modified)),
    });
  await endPeriods(db, scope, subscription.id);
}

/** Thuê bao đã ngừng trước khi hết kỳ thì quyền Pro của kỳ đó dừng đúng lúc Polar ghi nhận. */
async function endPeriods(db: Db, scope: Scope, polarSubscriptionId: string): Promise<void> {
  const rows = await db
    .select({ period: billingPeriods, order: billingOrders, endedAt: billingSubscriptions.endedAt })
    .from(billingPeriods)
    .innerJoin(billingOrders, eq(billingOrders.id, billingPeriods.orderId))
    .innerJoin(
      billingSubscriptions,
      and(
        eq(billingSubscriptions.environment, billingPeriods.environment),
        eq(billingSubscriptions.polarSubscriptionId, billingPeriods.polarSubscriptionId),
        eq(billingSubscriptions.checkoutId, billingOrders.checkoutId),
      ),
    )
    .where(
      and(
        eq(billingPeriods.environment, scope.environment),
        eq(billingPeriods.polarSubscriptionId, polarSubscriptionId),
        isNull(billingPeriods.endedAt),
        sql`${billingSubscriptions.endedAt} < ${billingPeriods.endsAt}`,
      ),
    );
  for (const { period, order, endedAt } of rows) {
    if (!endedAt || !order.appId || !order.userId) continue;
    const ledger = requireLedger();
    const endsAt = endedAt > period.startsAt ? endedAt : period.startsAt;
    const accountId = await ledger.account(db, order.appId, order.userId);
    await runBatch(
      db,
      db.update(billingPeriods).set({ endedAt: endsAt }).where(eq(billingPeriods.id, period.id)),
      ...ledger.endPeriod(db, { accountId, orderKey: orderKey(scope, order.polarOrderId), endsAt }),
    );
  }
}

// ─── Đơn ─────────────────────────────────────────────────────────────────────

/** Phí chưa về thì Polar gửi 0. Chỉ coi 0 là số thật khi khách không phải trả đồng nào. */
const knownFee = (order: PolarOrder): number | null =>
  order.platform_fee_amount > 0 || order.total_amount === 0 ? order.platform_fee_amount : null;

/** Kỳ được thanh toán nằm ở dòng của đơn. Kỳ hiện tại của thuê bao có thể đã sang tháng khác khi đơn đến muộn. */
function paidPeriod(order: PolarOrder): { startsAt: Date; endsAt: Date } | null {
  const items = order.items.filter((item) => !item.proration && item.start_timestamp && item.end_timestamp);
  const [item] = items;
  if (items.length !== 1 || !item?.start_timestamp || !item.end_timestamp) return null;
  const period = { startsAt: new Date(item.start_timestamp), endsAt: new Date(item.end_timestamp) };
  return period.startsAt < period.endsAt ? period : null;
}

/** So đơn với phiên đã chép giá lúc mua. Trả về lý do đầu tiên không khớp. */
function mismatch(order: PolarOrder, checkout: Checkout, scope: Scope): string | null {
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

export async function applyOrder(db: Db, scope: Scope, order: PolarOrder, seenAt = new Date()): Promise<void> {
  if (order.customer.organization_id !== scope.organizationId) {
    await openIssue(db, scope, {
      key: `order:${order.id}:organization`,
      kind: "wrong_organization",
      message: "Đơn thuộc tổ chức Polar khác",
      polarId: order.id,
    });
    return;
  }
  const checkout = await findCheckout(
    db,
    scope,
    [order.checkout_id, order.subscription?.checkout_id],
    [order.metadata["checkout_ref"], order.subscription?.metadata["checkout_ref"]],
  );
  const modified = stamp(order);
  const feeCents = knownFee(order);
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
  const byPolarId = and(eq(billingOrders.environment, scope.environment), eq(billingOrders.polarOrderId, order.id));
  const id = crypto.randomUUID();
  await db
    .insert(billingOrders)
    .values({
      id,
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
      ...(checkout && {
        appId: checkout.appId,
        userId: checkout.userId,
        checkoutId: checkout.id,
        offerId: checkout.offerId,
        kind: checkout.kind,
      }),
      ...state,
      paidAt: order.paid ? seenAt : null,
    })
    .onConflictDoUpdate({
      target: [billingOrders.environment, billingOrders.polarOrderId],
      set: {
        ...state,
        // Bản mới không có phí thì giữ số đã biết, không quay về "chưa rõ".
        feeCents: sql`coalesce(${feeCents}, ${billingOrders.feeCents})`,
        paidAt: sql`coalesce(${billingOrders.paidAt}, ${order.paid ? seenAt.getTime() : null})`,
      },
      setWhere: and(
        eq(billingOrders.organizationId, scope.organizationId),
        or(isNull(billingOrders.checkoutId), checkout ? eq(billingOrders.checkoutId, checkout.id) : undefined),
        lte(billingOrders.polarModifiedAt, modified),
      ),
    });
  let row = await db.select().from(billingOrders).where(byPolarId).get();
  if (!row) throw new Error("billing order missing after insert");
  if (row.organizationId !== scope.organizationId || (row.checkoutId && row.checkoutId !== checkout?.id)) return;
  if (feeCents !== null) {
    const previous = await db
      .select({ feeCents: billingFeeRevisions.feeCents })
      .from(billingFeeRevisions)
      .where(and(eq(billingFeeRevisions.orderId, row.id), lte(billingFeeRevisions.polarModifiedAt, modified)))
      .orderBy(desc(billingFeeRevisions.polarModifiedAt))
      .limit(1)
      .get();
    if (previous?.feeCents !== feeCents) {
      await db.insert(billingFeeRevisions).values({ orderId: row.id, polarModifiedAt: modified, feeCents }).onConflictDoNothing();
    }
  }
  if (!row.checkoutId && checkout) {
    await db
      .update(billingOrders)
      .set({ appId: checkout.appId, userId: checkout.userId, checkoutId: checkout.id, offerId: checkout.offerId, kind: checkout.kind })
      .where(and(eq(billingOrders.id, row.id), isNull(billingOrders.checkoutId)));
    row = await db.select().from(billingOrders).where(byPolarId).get();
    if (!row || row.checkoutId !== checkout.id) return;
  }

  if (order.paid && row.fulfillment !== "granted" && row.fulfillment !== "not_granted") await fulfill(db, scope, row, order, checkout);
  if (order.subscription && checkout?.kind === "pro" && order.customer.external_id === checkout.userId) {
    await applySubscription(db, scope, order.subscription, checkout);
  }
  await syncReversal(db, scope, row.id);
}

/** Cấp quyền và credit đúng một lần cho một đơn đã thu. */
async function fulfill(db: Db, scope: Scope, row: Order, order: PolarOrder, checkout: Checkout | null): Promise<void> {
  const review = async (kind: string, message: string) => {
    await db
      .update(billingOrders)
      .set({ fulfillment: "review", updatedAt: new Date() })
      .where(and(eq(billingOrders.id, row.id), inArray(billingOrders.fulfillment, ["waiting", "review"])));
    await openIssue(db, scope, {
      key: `order:${order.id}:${kind}`,
      kind,
      message,
      appId: checkout?.appId ?? null,
      orderId: row.id,
      polarId: order.id,
    });
  };
  if (!checkout) return review("unknown_checkout", "Đơn đã thu nhưng không đến từ phiên mua nào của hệ thống");
  const problem = mismatch(order, checkout, scope);
  if (problem) return review("order_mismatch", problem);

  // Đã hoàn hết trước khi kịp cấp thì không cấp nữa, thay vì cấp rồi thu hồi.
  if (Math.max(order.refunded_amount, row.refundedCents) >= order.net_amount) {
    await db.update(billingOrders).set({ fulfillment: "not_granted", updatedAt: new Date() }).where(eq(billingOrders.id, row.id));
    return;
  }

  const ledger = requireLedger();
  const accountId = await ledger.account(db, checkout.appId, checkout.userId);
  const credits = checkout.kind === "pro" ? checkout.unitCredits : (order.units ?? 0) * checkout.unitCredits;
  const period = checkout.kind === "pro" ? paidPeriod(order) : null;
  const statements: Statement[] = [];
  if (period && order.subscription_id) {
    statements.push(
      db
        .insert(billingPeriods)
        .values({ environment: scope.environment, polarSubscriptionId: order.subscription_id, orderId: row.id, ...period }),
    );
  }
  if (checkout.polarCheckoutId === order.checkout_id) {
    statements.push(
      db.update(billingCheckouts).set({ status: "closed", updatedAt: new Date() }).where(eq(billingCheckouts.id, checkout.id)),
    );
  }
  try {
    await runBatch(
      db,
      db
        .update(billingOrders)
        .set({
          fulfillment: "granted",
          credits,
          periodStart: period?.startsAt ?? null,
          periodEnd: period?.endsAt ?? null,
          grantedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(billingOrders.id, row.id)),
      ...statements,
      ...ledger.grant(db, {
        accountId,
        orderKey: orderKey(scope, order.id),
        amount: credits,
        valueCents: order.net_amount,
        offerVersion: checkout.offerId,
        kind: checkout.kind,
        ...(period && order.subscription_id && { period: { subscriptionKey: subscriptionKey(scope, order.subscription_id), ...period } }),
      }),
    );
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const current = await db
      .select({ fulfillment: billingOrders.fulfillment })
      .from(billingOrders)
      .where(eq(billingOrders.id, row.id))
      .get();
    if (current?.fulfillment === "granted") return;
    if (!period) throw error;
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
  if (!row) throw new NotReady("Chưa nhận được đơn gốc");
  return row;
}

async function saveAdjustment(
  db: Db,
  scope: Scope,
  order: Order,
  kind: "refund" | "dispute",
  value: PolarRefund | PolarDispute,
  polarDisputeId: string | null,
): Promise<void> {
  const modified = stamp(value);
  const state = {
    polarModifiedAt: modified,
    status: value.status,
    reason: value.reason ?? null,
    amountCents: value.amount,
    taxCents: value.tax_amount,
    polarDisputeId,
    updatedAt: new Date(),
  };
  await db
    .insert(billingAdjustments)
    .values({ environment: scope.environment, kind, polarId: value.id, orderId: order.id, ...state })
    .onConflictDoUpdate({
      target: [billingAdjustments.environment, billingAdjustments.kind, billingAdjustments.polarId],
      set: state,
      setWhere: and(eq(billingAdjustments.orderId, order.id), lte(billingAdjustments.polarModifiedAt, modified)),
    });
  await syncReversal(db, scope, order.id);
}

export async function applyRefund(db: Db, scope: Scope, refund: PolarRefund): Promise<void> {
  if (refund.organization_id !== scope.organizationId) return;
  const order = await requireOrder(db, scope, refund.order_id);
  await saveAdjustment(db, scope, order, "refund", refund, refund.dispute?.id ?? null);
}

export async function applyDispute(db: Db, scope: Scope, dispute: PolarDispute): Promise<void> {
  if (dispute.customer.organization_id !== scope.organizationId) return;
  const order = await requireOrder(db, scope, dispute.order_id);
  await saveAdjustment(db, scope, order, "dispute", dispute, dispute.id);
  if (DISPUTE_OPEN.has(dispute.status)) {
    await openIssue(db, scope, {
      key: `dispute:${dispute.id}:open`,
      kind: "dispute_open",
      message: "Khách đang tranh chấp khoản thanh toán này. Trả lời trong trang Disputes của Polar.",
      appId: order.appId,
      orderId: order.id,
      polarId: dispute.id,
    });
  } else await settleIssue(db, scope, order.id, "dispute_open", `Tranh chấp đã kết thúc: ${dispute.status}`);
}

const DISPUTE_OPEN = new Set(["needs_response", "under_review"]);
/** Tranh chấp thua thì đơn bên Polar vẫn ghi "paid" và hoàn 0 đồng, nên phải tính từ chính tranh chấp. */
const DISPUTE_LOST = new Set(["lost", "prevented"]);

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

/**
 * Đưa phần credit đã thu hồi về đúng với số tiền đã hoàn. Chỉ lấy phần chưa dùng của chính lô đó;
 * phần đã tiêu hoặc đang giữ chuyển cho nhân sự, không trừ sang lô khác và không làm ví âm.
 */
export async function syncReversal(db: Db, scope: Scope, orderId: string): Promise<void> {
  const order = await db.select().from(billingOrders).where(eq(billingOrders.id, orderId)).get();
  if (!order || order.fulfillment !== "granted" || !order.appId || !order.userId) return;
  const adjustments = await db.select().from(billingAdjustments).where(eq(billingAdjustments.orderId, orderId));
  const target = creditsToReverse(order.credits, returnedCents(order, adjustments), order.netCents);
  const disputed = adjustments.some((row) => row.kind === "dispute" && DISPUTE_OPEN.has(row.status));
  if (target === order.reversalTarget && target <= order.reversedCredits && disputed === order.lotFrozen) return;

  const ledger = requireLedger();
  const accountId = await ledger.account(db, order.appId, order.userId);
  const key = orderKey(scope, order.polarOrderId);
  const lot = await ledger.lot(db, accountId, key);
  if (!lot) throw new Error("paid lot missing for a granted order");

  const owed = Math.max(0, target - order.reversedCredits);
  const amount = Math.min(owed, lot.remaining);
  const freeze = ledger.freeze && disputed !== order.lotFrozen ? ledger.freeze(db, { accountId, orderKey: key, frozen: disputed }) : null;
  await runBatch(
    db,
    db
      .update(billingOrders)
      .set({
        reversalTarget: target,
        reversedCredits: sql`${billingOrders.reversedCredits} + ${amount}`,
        ...(freeze && { lotFrozen: disputed }),
        updatedAt: new Date(),
      })
      .where(eq(billingOrders.id, order.id)),
    // Mã gắn với số đã thu hồi trước đó: hai lần chạy cùng lúc đọc cùng một số thì chỉ một lần ghi được.
    ...(amount > 0 ? ledger.reverse(db, { accountId, orderKey: key, adjustmentKey: `${key}:adj:${order.reversedCredits}`, amount }) : []),
    ...(freeze ?? []),
  );

  const issue = { appId: order.appId, orderId: order.id, polarId: order.polarOrderId };
  // Credit đã hết hạn thì khách không còn giữ gì để thu hồi.
  const unrecovered = Math.min(owed - amount, lot.spent + lot.held);
  if (unrecovered > 0) {
    await openIssue(db, scope, {
      ...issue,
      key: `order:${order.polarOrderId}:unrecovered:${target}`,
      kind: "credits_unrecovered",
      message: `Đã hoàn tiền nhưng còn ${unrecovered} credit của đơn đã dùng (${lot.spent}) hoặc đang giữ (${lot.held})`,
    });
  }
  if (unrecovered === 0 && order.reversalTarget > order.reversedCredits) {
    await settleIssue(db, scope, order.id, "credits_unrecovered", "Đã thu hồi đủ credit");
  }
  if (target < order.reversedCredits) {
    await openIssue(db, scope, {
      ...issue,
      key: `order:${order.polarOrderId}:over_reversed:${target}`,
      kind: "refund_undone",
      message: `Lần hoàn tiền đã bị hủy sau khi thu hồi. Đã thu hồi dư ${order.reversedCredits - target} credit`,
    });
  }
  if (order.kind === "pro" && target === order.credits && order.polarSubscriptionId) {
    const subscription = await db
      .select({ endedAt: billingSubscriptions.endedAt })
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.environment, scope.environment),
          eq(billingSubscriptions.polarSubscriptionId, order.polarSubscriptionId),
        ),
      )
      .get();
    if (!subscription?.endedAt) {
      await openIssue(db, scope, {
        ...issue,
        key: `order:${order.polarOrderId}:subscription_active`,
        kind: "refunded_subscription_active",
        message: "Đã hoàn hết tiền kỳ Pro nhưng thuê bao vẫn chạy. Hủy trên Polar nếu muốn dừng quyền.",
      });
    }
  }
}
