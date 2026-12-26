import { and, eq, exists, gt, inArray, isNull, lt, ne, notExists, or, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import {
  billingAdjustments,
  billingEvents,
  billingIssues,
  billingOrders,
  billingPeriods,
  billingSubscriptions,
} from "../../db/schema/index.ts";
import { guard } from "../ledger.ts";
import type { BillingLedger, Statement } from "./ledger.ts";
import { PolarDispute, PolarEvent, PolarOrder, PolarRefund, PolarSubscription } from "./payloads.ts";
import { type Scope, stamp } from "./polar.ts";

/*
 * Sự kiện đã xác minh nhưng chưa áp. Webhook chỉ lưu rồi trả lời, nên giữa lúc đó và lúc áp, credit sắp bị
 * thu hồi vẫn có thể được giữ cho job mới. Vì vậy lúc lưu sự kiện, đúng lô nó nhắm tới bị tạm khóa trong cùng
 * giao dịch. Đây chỉ là tạm khóa: không trừ credit, không đổi quyền. Áp xong sự kiện thì tính lại và mở ra.
 */
/** Trạng thái tranh chấp làm khách mất quyền dùng lô: đang mở, hoặc đã thua. */
export const DISPUTE_OPEN = new Set(["needs_response", "under_review"]);
/** Tranh chấp thua thì đơn bên Polar vẫn ghi "paid" và hoàn 0 đồng, nên phải tính từ chính tranh chấp. */
export const DISPUTE_LOST = new Set(["lost", "prevented"]);

type Claim =
  | {
      on: "adjustment";
      kind: "refund" | "dispute";
      polarId: string;
      polarOrderId: string;
      modified: string;
    }
  | {
      on: "order";
      polarOrderId: string;
      modified: string;
      refundedCents: number;
      customerId: string;
      userId: string;
      subscriptionId: string | null;
      productId: string | null;
    }
  | {
      on: "subscription";
      polarSubscriptionId: string;
      modified: string;
      customerId: string;
      userId: string;
      endedAt: Date;
    };

/** Điều sự kiện này sẽ lấy lại nếu được áp. Null khi nó không lấy lại gì, sai cấu trúc hoặc thuộc tổ chức khác. */
function claimOf(scope: Scope, type: string, data: unknown): Claim | null {
  switch (type.split(".")[0]) {
    case "refund": {
      const refund = PolarRefund.safeParse(data).data;
      if (refund?.organization_id !== scope.organizationId || refund.status !== "succeeded" || refund.amount <= 0) return null;
      return {
        on: "adjustment",
        kind: "refund",
        polarId: refund.id,
        polarOrderId: refund.order_id,
        modified: stamp(refund),
      };
    }
    case "dispute": {
      const dispute = PolarDispute.safeParse(data).data;
      if (dispute?.customer.organization_id !== scope.organizationId) return null;
      if (!DISPUTE_OPEN.has(dispute.status) && !DISPUTE_LOST.has(dispute.status)) return null;
      return {
        on: "adjustment",
        kind: "dispute",
        polarId: dispute.id,
        polarOrderId: dispute.order_id,
        modified: stamp(dispute),
      };
    }
    case "order": {
      const order = PolarOrder.safeParse(data).data;
      if (order?.customer.organization_id !== scope.organizationId || !order.customer.external_id || order.refunded_amount <= 0)
        return null;
      return {
        on: "order",
        polarOrderId: order.id,
        modified: stamp(order),
        refundedCents: order.refunded_amount,
        customerId: order.customer_id,
        userId: order.customer.external_id,
        subscriptionId: order.subscription_id,
        productId: order.product_id,
      };
    }
    case "subscription": {
      const subscription = PolarSubscription.safeParse(data).data;
      if (subscription?.customer.organization_id !== scope.organizationId || !subscription.customer.external_id) return null;
      // Hẹn ngừng ở tương lai thì tới lúc đó quyền mới hết; chưa có gì để khóa.
      if (!subscription.ended_at || new Date(subscription.ended_at) > new Date()) return null;
      return {
        on: "subscription",
        polarSubscriptionId: subscription.id,
        modified: stamp(subscription),
        customerId: subscription.customer_id,
        userId: subscription.customer.external_id,
        endedAt: new Date(subscription.ended_at),
      };
    }
    default:
      return null;
  }
}

/** Những đơn đã cấp mà yêu cầu này còn hiệu lực: đúng chủ, và mới hơn mọi thứ đã áp. */
function affectedOrders(db: Db, scope: Scope, claim: Claim): SQL | undefined {
  const own = and(
    eq(billingOrders.environment, scope.environment),
    eq(billingOrders.organizationId, scope.organizationId),
    eq(billingOrders.fulfillment, "granted"),
  );
  if (claim.on === "adjustment") {
    return and(
      own,
      eq(billingOrders.polarOrderId, claim.polarOrderId),
      notExists(
        db
          .select({ one: sql`1` })
          .from(billingAdjustments)
          .where(
            and(
              eq(billingAdjustments.environment, scope.environment),
              eq(billingAdjustments.kind, claim.kind),
              eq(billingAdjustments.polarId, claim.polarId),
              or(sql`${billingAdjustments.polarModifiedAt} >= ${claim.modified}`, ne(billingAdjustments.orderId, billingOrders.id)),
            ),
          ),
      ),
    );
  }
  if (claim.on === "order") {
    return and(
      own,
      eq(billingOrders.polarOrderId, claim.polarOrderId),
      eq(billingOrders.userId, claim.userId),
      eq(billingOrders.polarCustomerId, claim.customerId),
      sql`${billingOrders.polarSubscriptionId} IS ${claim.subscriptionId}`,
      sql`${billingOrders.productId} IS ${claim.productId}`,
      lt(billingOrders.polarModifiedAt, claim.modified),
      lt(billingOrders.refundedCents, claim.refundedCents),
    );
  }
  return and(
    own,
    eq(billingOrders.polarSubscriptionId, claim.polarSubscriptionId),
    eq(billingOrders.userId, claim.userId),
    exists(
      db
        .select({ one: sql`1` })
        .from(billingSubscriptions)
        .where(
          and(
            eq(billingSubscriptions.environment, scope.environment),
            eq(billingSubscriptions.polarSubscriptionId, claim.polarSubscriptionId),
            eq(billingSubscriptions.checkoutId, billingOrders.checkoutId),
            eq(billingSubscriptions.polarCustomerId, claim.customerId),
            lt(billingSubscriptions.polarModifiedAt, claim.modified),
          ),
        ),
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(billingPeriods)
        .where(and(eq(billingPeriods.orderId, billingOrders.id), isNull(billingPeriods.endedAt), gt(billingPeriods.endsAt, claim.endedAt))),
    ),
  );
}

/** Mọi điều kiện nằm trong SQL: xét đúng trạng thái lúc ghi, kể cả những gì cùng batch vừa đổi, và không bao giờ làm hỏng batch. */
function holdClaim(db: Db, scope: Scope, ledger: BillingLedger, claim: Claim, when?: SQL): Statement[] {
  if (!ledger.hold) return [];
  const affected = and(affectedOrders(db, scope, claim), when);
  const { environment, organizationId, polarOrderId } = billingOrders;
  // Ghép giống `orderKey`.
  const lots = db
    .select({
      key: sql`'polar:' || ${environment} || ':' || ${organizationId} || ':order:' || ${polarOrderId}`,
    })
    .from(billingOrders)
    .where(affected);
  return [
    ...ledger.hold(db, sql`${lots}`),
    db
      .update(billingOrders)
      .set({ lotFrozen: true, updatedAt: new Date() })
      .where(and(affected, eq(billingOrders.lotFrozen, false))),
  ];
}

/** Ghép ngay sau câu lưu sự kiện. Polar gửi lại một sự kiện đã áp xong thì không khóa gì. */
export function holdOnReceipt(
  db: Db,
  scope: Scope,
  ledger: BillingLedger | null,
  event: { key: string; type: string; data: unknown },
): Statement[] {
  const claim = ledger && claimOf(scope, event.type, event.data);
  if (!claim) return [];
  const waiting = db
    .select({ one: sql`1` })
    .from(billingEvents)
    .where(and(eq(billingEvents.environment, scope.environment), eq(billingEvents.key, event.key), eq(billingEvents.status, "pending")));
  return holdClaim(db, scope, ledger, claim, sql`EXISTS ${waiting}`);
}

/**
 * Những khóa còn phải giữ trên đơn này vì sự kiện khác vẫn đang chờ, hoặc đã hỏng mà nhân sự chưa xem.
 * Chỉ đọc hàng đợi, không đọc lịch sử. `hold` đặt cuối batch; `unchanged` làm hỏng batch nếu hàng đợi đã đổi.
 */
export async function waitingHolds(
  db: Db,
  scope: Scope,
  ledger: BillingLedger,
  { polarOrderId, polarSubscriptionId }: Pick<typeof billingOrders.$inferSelect, "polarOrderId" | "polarSubscriptionId">,
): Promise<{ unchanged: Statement; hold: Statement[] }> {
  const unseen = db
    .select({ one: sql`1` })
    .from(billingIssues)
    .where(and(eq(billingIssues.eventId, billingEvents.id), eq(billingIssues.status, "open")));
  const about = and(
    inArray(billingEvents.status, ["pending", "failed"]),
    or(eq(billingEvents.status, "pending"), exists(unseen)),
    // Dấu + giữ D1 đi theo chỉ mục trạng thái. Thiếu nó, D1 chọn chỉ mục theo môi trường và đọc cả lịch sử.
    sql`+${billingEvents.environment} = ${scope.environment}`,
    eq(billingEvents.organizationId, scope.organizationId),
    or(
      inArray(billingEvents.polarId, polarSubscriptionId ? [polarOrderId, polarSubscriptionId] : [polarOrderId]),
      sql`json_extract(${billingEvents.body}, '$.data.order_id') = ${polarOrderId}`,
    ),
  );
  const events = await db
    .select({
      id: billingEvents.id,
      type: billingEvents.type,
      body: billingEvents.body,
    })
    .from(billingEvents)
    .where(about)
    .orderBy(billingEvents.id);
  const ids = db.select({ id: billingEvents.id }).from(billingEvents).where(about).orderBy(billingEvents.id);
  return {
    unchanged: guard(db, sql`(SELECT coalesce(group_concat(id), '') FROM ${ids}) = ${events.map(({ id }) => id).join(",")}`),
    hold: events.flatMap(({ type, body }) => {
      const claim = claimOf(scope, type, PolarEvent.parse(JSON.parse(body)).data);
      return claim ? holdClaim(db, scope, ledger, claim) : [];
    }),
  };
}
