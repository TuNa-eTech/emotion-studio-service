import type {
  BillingEvent,
  BillingIssue,
  BillingOrder,
  BillingOrderDetail,
  BillingOrderPage,
  BillingOrderQuery,
  BillingOverview,
  BillingSubscription,
  PolarProduct,
  ResolveIssue,
  SalesQuery,
  SalesReport,
  SetDisputeFee,
} from "@app-hub/contracts";
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNotNull, isNull, lt, max, or, type SQL, sql, sum } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import {
  billingAdjustments,
  billingCheckouts,
  billingEvents,
  billingFeeRevisions,
  billingIssues,
  billingOffers,
  billingOrders,
  billingSubscriptions,
  billingSync,
  user,
} from "../../db/schema/index.ts";
import { AppError, notFound } from "../../lib/errors.ts";
import { toUser } from "../licenses.ts";
import { syncReversal } from "./apply.ts";
import { retryEvent } from "./inbox.ts";
import { ledgerReady, requireLedger } from "./ledger.ts";
import { audit, DEFAULT_OFFER, requireConfig, salesState, toOffer } from "./offers.ts";
import { describePolarError, orderKey, polarClient } from "./polar.ts";
import { resyncOrder } from "./reconcile.ts";

/** Dữ liệu và thao tác thanh toán cho CMS. Không trả nội dung sự kiện, địa chỉ thanh toán hay khóa. */
const iso = (date: Date | null) => date?.toISOString() ?? null;

export async function getOverview(env: Env, db: Db, appId: string): Promise<BillingOverview> {
  const { config, offer, salesEnabled, selling } = await salesState(env, db, appId);
  const environment = env.POLAR_ENVIRONMENT;
  const [pending, issues, synced] = await db.batch([
    db
      .select({ total: count() })
      .from(billingEvents)
      .where(and(visibleEvents(env, appId), eq(billingEvents.status, "pending"))),
    db
      .select({ total: count() })
      .from(billingIssues)
      .where(and(visibleIssues(environment, appId), eq(billingIssues.status, "open"))),
    db
      .select({ at: max(billingSync.finishedAt) })
      .from(billingSync)
      .where(and(eq(billingSync.environment, environment), inArray(billingSync.scope, ["", appId]))),
  ]);
  return {
    environment,
    organizationId: env.POLAR_ORGANIZATION_ID,
    selling,
    allowedByConfig: config !== null,
    apiTokenSet: !!config?.accessToken,
    webhookSecretSet: !!config?.webhookSecret,
    ledgerReady: ledgerReady(),
    salesEnabled,
    published: offer && offer.organizationId === config?.organizationId ? toOffer(offer) : null,
    pendingEvents: pending[0]?.total ?? 0,
    openIssues: issues[0]?.total ?? 0,
    lastReconciledAt: iso(synced[0]?.at ?? null),
  };
}

export async function listProducts(env: Env): Promise<PolarProduct[]> {
  const config = requireConfig(env);
  const client = polarClient(config);
  if (!client) throw new AppError("service_paused", "Chưa có token để đọc sản phẩm từ Polar");
  try {
    const { items } = await client.products.list({ organization_id: config.organizationId, is_archived: false, limit: 100 });
    return items.map(({ id, name, recurring_interval, prices }) => {
      const price = prices.find(({ is_archived }) => !is_archived);
      const unitCents =
        price?.amount_type === "fixed"
          ? price.price_amount
          : price?.amount_type === "unit_based"
            ? Number(price.tiers.tiers[0]?.unit_amount ?? Number.NaN)
            : null;
      return { id, name, interval: recurring_interval, unitCents: Number.isFinite(unitCents) ? unitCents : null };
    });
  } catch (error) {
    console.error({ message: "polar products failed", error: describePolarError(error) });
    throw new AppError("service_paused", "Chưa đọc được sản phẩm từ Polar");
  }
}

// ─── Đơn ─────────────────────────────────────────────────────────────────────

/** Phí dự kiến khi Polar chưa báo. Polar tính phí trên tổng tiền gồm cả thuế. */
const estimatedFee = sql<number>`CASE WHEN ${billingOrders.totalCents} = 0 THEN 0 ELSE
  (${billingOrders.totalCents} * coalesce(json_extract(${billingOffers.values}, '$.feeEstimateBps'), ${DEFAULT_OFFER.feeEstimateBps}) + 9999) / 10000
  + coalesce(json_extract(${billingOffers.values}, '$.feeEstimateFixedCents'), ${DEFAULT_OFFER.feeEstimateFixedCents}) END`;

const joinedOrders = (db: Db) =>
  db
    .select({ order: billingOrders, user, offerVersion: billingOffers.version, estimatedFeeCents: estimatedFee })
    .from(billingOrders)
    .leftJoin(user, eq(user.id, billingOrders.userId))
    .leftJoin(billingOffers, eq(billingOffers.id, billingOrders.offerId))
    .$dynamic();
type JoinedOrder = Awaited<ReturnType<typeof joinedOrders>>[number];

const toOrder = ({ order, user, offerVersion, estimatedFeeCents }: JoinedOrder): BillingOrder => ({
  id: order.id,
  polarOrderId: order.polarOrderId,
  kind: order.kind,
  billingReason: order.billingReason,
  status: order.status,
  fulfillment: order.fulfillment,
  user: user ? toUser(user) : null,
  currency: order.currency,
  subtotalCents: order.subtotalCents,
  discountCents: order.discountCents,
  netCents: order.netCents,
  taxCents: order.taxCents,
  totalCents: order.totalCents,
  refundedCents: order.refundedCents,
  feeCents: order.feeCents,
  estimatedFeeCents,
  units: order.units,
  credits: order.credits,
  offerVersion,
  periodStart: iso(order.periodStart),
  periodEnd: iso(order.periodEnd),
  paidAt: iso(order.paidAt),
  createdAt: order.polarCreatedAt.toISOString(),
});

/** Đơn chưa đối chiếu được giữ trong D1, không chia sẻ cho nhân sự từng ứng dụng. */
const visibleOrders = (env: Env, appId: string) =>
  and(
    eq(billingOrders.environment, env.POLAR_ENVIRONMENT),
    eq(billingOrders.organizationId, env.POLAR_ORGANIZATION_ID),
    eq(billingOrders.appId, appId),
  );

export async function listOrders(env: Env, db: Db, appId: string, query: BillingOrderQuery): Promise<BillingOrderPage> {
  const limit = query.limit ?? 50;
  const where: (SQL | undefined)[] = [visibleOrders(env, appId)];
  if (query.userId) where.push(eq(billingOrders.userId, query.userId));
  if (query.email) where.push(eq(user.email, query.email.toLowerCase()));
  if (query.kind) where.push(eq(billingOrders.kind, query.kind));
  if (query.fulfillment) where.push(eq(billingOrders.fulfillment, query.fulfillment));
  if (query.from) where.push(gte(billingOrders.polarCreatedAt, new Date(query.from)));
  if (query.to) where.push(lt(billingOrders.polarCreatedAt, new Date(query.to)));
  if (query.cursor) {
    const [, ms, id] = /^(\d+):([\w-]+)$/.exec(query.cursor) ?? [];
    if (!ms || !id) throw new AppError("bad_request", "Mốc trang không hợp lệ");
    const at = new Date(Number(ms));
    where.push(or(lt(billingOrders.polarCreatedAt, at), and(eq(billingOrders.polarCreatedAt, at), lt(billingOrders.id, id))));
  }
  const rows = await joinedOrders(db)
    .where(and(...where))
    .orderBy(desc(billingOrders.polarCreatedAt), desc(billingOrders.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1)?.order;
  return { items: page.map(toOrder), next: rows.length > limit && last ? `${last.polarCreatedAt.getTime()}:${last.id}` : null };
}

async function requireOrder(env: Env, db: Db, appId: string, id: string): Promise<JoinedOrder> {
  const row = await joinedOrders(db)
    .where(and(visibleOrders(env, appId), eq(billingOrders.id, id)))
    .get();
  if (!row) throw notFound("đơn");
  return row;
}

export async function getOrder(env: Env, db: Db, appId: string, id: string): Promise<BillingOrderDetail> {
  const row = await requireOrder(env, db, appId, id);
  const { order } = row;
  const [adjustments, fees, issues] = await db.batch([
    db.select().from(billingAdjustments).where(eq(billingAdjustments.orderId, id)).orderBy(asc(billingAdjustments.createdAt)),
    db.select().from(billingFeeRevisions).where(eq(billingFeeRevisions.orderId, id)).orderBy(asc(billingFeeRevisions.polarModifiedAt)),
    db
      .select()
      .from(billingIssues)
      .where(and(visibleIssues(env.POLAR_ENVIRONMENT, appId), eq(billingIssues.orderId, id)))
      .orderBy(desc(billingIssues.createdAt)),
  ]);
  let lot: BillingOrderDetail["lot"] = null;
  if (ledgerReady() && order.appId && order.userId && order.fulfillment === "granted") {
    const ledger = requireLedger();
    lot = await ledger.lot(db, await ledger.account(db, order.appId, order.userId), orderKey(order, order.polarOrderId));
  }
  const owed = Math.max(0, order.reversalTarget - order.reversedCredits);
  return {
    ...toOrder(row),
    adjustments: adjustments.map((item) => ({
      id: item.id,
      kind: item.kind,
      polarId: item.polarId,
      status: item.status,
      reason: item.reason,
      amountCents: item.amountCents,
      taxCents: item.taxCents,
      feeCents: item.feeCents,
      createdAt: item.createdAt.toISOString(),
    })),
    reversedCredits: order.reversedCredits,
    unrecoveredCredits: lot ? Math.min(owed, lot.spent + lot.held) : owed,
    fees: fees.map(({ feeCents, observedAt }) => ({ feeCents, observedAt: observedAt.toISOString() })),
    issues: issues.map(toIssue),
    lot,
  };
}

export async function resync(env: Env, db: Db, appId: string, id: string, actor: string, reason: string): Promise<BillingOrderDetail> {
  const config = requireConfig(env);
  const { order } = await requireOrder(env, db, appId, id);
  await audit(db, config, { appId, actor, action: "order.resync", targetId: id, reason });
  await askPolar(() => resyncOrder(env, db, appId, order.polarOrderId));
  await syncReversal(db, config, id);
  return getOrder(env, db, appId, id);
}

async function askPolar(run: () => Promise<boolean>): Promise<void> {
  const reached = await run().catch((error: unknown) => {
    console.error({ message: "polar resync failed", error: describePolarError(error) });
    return false;
  });
  if (!reached) throw new AppError("service_paused", "Chưa hỏi được Polar. Hãy thử lại.");
}

export async function setAdjustmentFee(
  env: Env,
  db: Db,
  appId: string,
  id: string,
  input: SetDisputeFee,
  actor: string,
): Promise<BillingOrderDetail> {
  const config = requireConfig(env);
  const row = await db
    .select({ orderId: billingAdjustments.orderId, kind: billingAdjustments.kind, feeCents: billingAdjustments.feeCents })
    .from(billingAdjustments)
    .where(and(eq(billingAdjustments.id, id), eq(billingAdjustments.environment, config.environment)))
    .get();
  if (!row) throw notFound("tranh chấp");
  await requireOrder(env, db, appId, row.orderId);
  if (row.kind !== "dispute") throw new AppError("invalid_state", "Chỉ nhập phí cho tranh chấp");
  await db.batch([
    db.update(billingAdjustments).set({ feeCents: input.feeCents, updatedAt: new Date() }).where(eq(billingAdjustments.id, id)),
    audit(db, config, {
      appId,
      actor,
      action: "dispute.fee",
      targetId: id,
      reason: input.reason,
      detail: { before: row.feeCents, after: input.feeCents },
    }),
  ]);
  return getOrder(env, db, appId, row.orderId);
}

// ─── Thuê bao, việc cần xem, sự kiện ─────────────────────────────────────────

export async function listSubscriptions(env: Env, db: Db, appId: string): Promise<BillingSubscription[]> {
  const rows = await db
    .select({ subscription: billingSubscriptions, user, offerVersion: billingOffers.version })
    .from(billingSubscriptions)
    .innerJoin(user, eq(user.id, billingSubscriptions.userId))
    .innerJoin(billingOffers, eq(billingOffers.id, billingSubscriptions.offerId))
    .where(
      and(
        eq(billingSubscriptions.appId, appId),
        eq(billingSubscriptions.organizationId, env.POLAR_ORGANIZATION_ID),
        eq(billingSubscriptions.environment, env.POLAR_ENVIRONMENT),
      ),
    )
    .orderBy(desc(billingSubscriptions.createdAt))
    .limit(200);
  return rows.map(({ subscription, user, offerVersion }) => ({
    id: subscription.id,
    polarSubscriptionId: subscription.polarSubscriptionId,
    user: toUser(user),
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    periodStart: subscription.periodStart.toISOString(),
    periodEnd: subscription.periodEnd.toISOString(),
    endedAt: iso(subscription.endedAt),
    offerVersion,
  }));
}

const visibleIssues = (environment: BillingOverview["environment"], appId: string) =>
  and(eq(billingIssues.environment, environment), eq(billingIssues.appId, appId));

const toIssue = (row: typeof billingIssues.$inferSelect): BillingIssue => ({
  id: row.id,
  kind: row.kind,
  status: row.status,
  orderId: row.orderId,
  polarId: row.polarId,
  message: row.message,
  resolution: row.resolution,
  resolvedBy: row.resolvedBy,
  resolvedAt: iso(row.resolvedAt),
  createdAt: row.createdAt.toISOString(),
});

export async function listIssues(env: Env, db: Db, appId: string, status: BillingIssue["status"]): Promise<BillingIssue[]> {
  const rows = await db
    .select()
    .from(billingIssues)
    .where(and(visibleIssues(env.POLAR_ENVIRONMENT, appId), eq(billingIssues.status, status)))
    .orderBy(desc(billingIssues.createdAt))
    .limit(200);
  return rows.map(toIssue);
}

/** Nguyên nhân còn không sau khi chạy lại. Loại không tự kiểm tra được thì coi là còn. */
async function stillBroken(db: Db, issue: typeof billingIssues.$inferSelect): Promise<boolean> {
  if (issue.eventId) {
    const event = await db.select({ status: billingEvents.status }).from(billingEvents).where(eq(billingEvents.id, issue.eventId)).get();
    return event?.status !== "processed";
  }
  if (!issue.orderId) return true;
  const order = await db.select().from(billingOrders).where(eq(billingOrders.id, issue.orderId)).get();
  if (!order) return true;
  if (["unknown_checkout", "order_mismatch", "duplicate_period"].includes(issue.kind)) return order.fulfillment === "review";
  if (issue.kind === "credits_unrecovered") return order.reversedCredits < order.reversalTarget;
  if (issue.kind === "refunded_subscription_active" && order.polarSubscriptionId) {
    if (order.reversalTarget < order.credits) return false;
    const subscription = await db
      .select({ endedAt: billingSubscriptions.endedAt })
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.environment, order.environment),
          eq(billingSubscriptions.organizationId, order.organizationId),
          eq(billingSubscriptions.polarSubscriptionId, order.polarSubscriptionId),
        ),
      )
      .get();
    return !subscription?.endedAt;
  }
  return true;
}

export async function resolveIssue(env: Env, db: Db, appId: string, id: string, input: ResolveIssue, actor: string): Promise<BillingIssue> {
  const config = requireConfig(env);
  const where = and(visibleIssues(config.environment, appId), eq(billingIssues.id, id));
  const issue = await db.select().from(billingIssues).where(where).get();
  if (!issue) throw notFound("việc cần xem");
  if (issue.status === "resolved") return toIssue(issue);

  await audit(db, config, { appId, actor, action: `issue.${input.action}`, targetId: id, reason: input.reason });
  if (input.action === "retry") {
    if (issue.eventId) await retryEvent(env, db, appId, issue.eventId);
    else if (issue.orderId) {
      const { order } = await requireOrder(env, db, appId, issue.orderId);
      await askPolar(() => resyncOrder(env, db, appId, order.polarOrderId));
      await syncReversal(db, config, order.id);
    } else throw new AppError("invalid_state", "Việc này không chạy lại được");
  }
  if (input.action === "dismiss" || !(await stillBroken(db, issue))) {
    await db
      .update(billingIssues)
      .set({ status: "resolved", resolution: input.reason, resolvedBy: actor, resolvedAt: new Date() })
      .where(and(where, eq(billingIssues.status, "open")));
  }
  return toIssue((await db.select().from(billingIssues).where(where).get()) ?? issue);
}

const toEvent = (row: Pick<typeof billingEvents.$inferSelect, keyof typeof eventColumns>): BillingEvent => ({
  ...row,
  receivedAt: row.receivedAt.toISOString(),
  processedAt: iso(row.processedAt),
});
const eventColumns = {
  id: billingEvents.id,
  source: billingEvents.source,
  type: billingEvents.type,
  status: billingEvents.status,
  attempts: billingEvents.attempts,
  error: billingEvents.error,
  polarId: billingEvents.polarId,
  receivedAt: billingEvents.receivedAt,
  processedAt: billingEvents.processedAt,
};

const visibleEvents = (env: Env, appId: string) =>
  and(
    eq(billingEvents.environment, env.POLAR_ENVIRONMENT),
    eq(billingEvents.organizationId, env.POLAR_ORGANIZATION_ID),
    eq(billingEvents.appId, appId),
  );

export async function listEvents(env: Env, db: Db, appId: string, status?: BillingEvent["status"]): Promise<BillingEvent[]> {
  const rows = await db
    .select(eventColumns)
    .from(billingEvents)
    .where(and(visibleEvents(env, appId), status && eq(billingEvents.status, status)))
    .orderBy(desc(billingEvents.receivedAt))
    .limit(200);
  return rows.map(toEvent);
}

export async function rerunEvent(env: Env, db: Db, appId: string, id: string, actor: string, reason: string): Promise<BillingEvent> {
  const config = requireConfig(env);
  const byId = and(eq(billingEvents.id, id), visibleEvents(env, appId));
  if (!(await db.select({ id: billingEvents.id }).from(billingEvents).where(byId).get())) throw notFound("sự kiện");
  await audit(db, config, { appId, actor, action: "event.retry", targetId: id, reason });
  await retryEvent(env, db, appId, id);
  const row = await db.select(eventColumns).from(billingEvents).where(byId).get();
  if (!row) throw notFound("sự kiện");
  return toEvent(row);
}

// ─── Báo cáo bán hàng ────────────────────────────────────────────────────────

const total = (value: SQL | Parameters<typeof sum>[0]) => sql<number>`coalesce(sum(${value}), 0)`.mapWith(Number);

export async function salesReport(env: Env, db: Db, appId: string, { from, to }: SalesQuery): Promise<SalesReport> {
  const environment = env.POLAR_ENVIRONMENT;
  const [start, end] = [new Date(from), new Date(to)];
  const paid = and(
    eq(billingOrders.organizationId, env.POLAR_ORGANIZATION_ID),
    eq(billingOrders.environment, environment),
    eq(billingOrders.appId, appId),
    eq(billingOrders.paid, true),
    isNotNull(billingOrders.kind),
    gte(billingOrders.paidAt, start),
    lt(billingOrders.paidAt, end),
  );
  const missing = isNull(billingOrders.feeCents);
  const [rows, customers, disputes, checkouts] = await db.batch([
    db
      .select({
        kind: billingOrders.kind,
        currency: billingOrders.currency,
        orders: count(),
        firstOrders: total(sql`${billingOrders.billingReason} = 'subscription_create'`),
        renewals: total(sql`${billingOrders.billingReason} = 'subscription_cycle'`),
        netCents: total(billingOrders.netCents),
        taxCents: total(billingOrders.taxCents),
        refundedCents: total(billingOrders.refundedCents),
        knownFeeCents: total(billingOrders.feeCents),
        estimatedFeeCents: total(sql`CASE WHEN ${missing} THEN ${estimatedFee} ELSE 0 END`),
        ordersMissingFee: total(missing),
        credits: total(billingOrders.credits),
      })
      .from(billingOrders)
      .leftJoin(billingOffers, eq(billingOffers.id, billingOrders.offerId))
      .where(paid)
      .groupBy(billingOrders.kind, billingOrders.currency),
    db
      .select({ total: countDistinct(billingOrders.userId) })
      .from(billingOrders)
      .where(paid),
    db
      .select({
        amount: total(billingAdjustments.amountCents),
        fee: total(billingAdjustments.feeCents),
        missing: total(isNull(billingAdjustments.feeCents)),
      })
      .from(billingAdjustments)
      .innerJoin(billingOrders, eq(billingOrders.id, billingAdjustments.orderId))
      .where(and(paid, eq(billingAdjustments.kind, "dispute"), inArray(billingAdjustments.status, ["lost", "prevented"]))),
    db
      .select({
        kind: billingCheckouts.kind,
        started: countDistinct(billingCheckouts.id),
        users: countDistinct(billingCheckouts.userId),
        paidUsers: countDistinct(billingOrders.userId),
      })
      .from(billingCheckouts)
      .leftJoin(billingOrders, and(eq(billingOrders.checkoutId, billingCheckouts.id), eq(billingOrders.paid, true)))
      .where(
        and(
          eq(billingCheckouts.environment, environment),
          eq(billingCheckouts.appId, appId),
          eq(billingCheckouts.organizationId, env.POLAR_ORGANIZATION_ID),
          gte(billingCheckouts.createdAt, start),
          lt(billingCheckouts.createdAt, end),
        ),
      )
      .groupBy(billingCheckouts.kind),
  ]);
  return {
    from,
    to,
    rows: rows.flatMap(({ kind, ...row }) => (kind ? [{ kind, ...row }] : [])),
    customers: customers[0]?.total ?? 0,
    disputedCents: disputes[0]?.amount ?? 0,
    disputeFeeCents: disputes[0]?.fee ?? 0,
    disputesMissingFee: disputes[0]?.missing ?? 0,
    checkouts,
  };
}
