import { z } from "zod";
import { stamp } from "../keys.ts";
import { type Change, DISPUTE_LOST, DISPUTE_OPEN, type ProviderModule } from "../types.ts";
import { assertPolarUrl } from "./config.ts";
import { PolarDispute, PolarEvent, PolarOrder, PolarRefund, PolarSubscription } from "./payloads.ts";

const HANDLED = new Set(["order", "subscription", "refund", "dispute", "checkout"]);
/** Loại mục của một sự kiện, hoặc null khi sự kiện không liên quan tới tiền. */
export function polarResource(type: string): Change["resource"] | null {
  const name = type.split(".")[0] ?? "";
  return HANDLED.has(name) ? (name as Change["resource"]) : null;
}

const CheckoutRef = z.object({
  checkout_id: z.string().nullish(),
  metadata: z.object({ checkout_ref: z.unknown().optional() }).nullish(),
});
const Reference = z.object({
  id: z.string(),
  ...CheckoutRef.shape,
  subscription: CheckoutRef.nullish(),
  customer: z.object({ organization_id: z.string() }).nullish(),
  organization_id: z.string().optional(),
  order_id: z.string().optional(),
});

export const polarModule: ProviderModule = {
  id: "polar",
  name: "Polar",
  assertUrl: assertPolarUrl,

  references(scope, type, data) {
    const resource = polarResource(type);
    const ref = Reference.safeParse(data).data;
    if (!resource || !ref || (ref.customer?.organization_id ?? ref.organization_id) !== scope.organizationId) return null;
    return {
      id: ref.id,
      resource,
      orderId: ref.order_id,
      checkoutIds: resource === "checkout" ? [ref.id] : [ref.checkout_id, ref.subscription?.checkout_id],
      refs: resource === "checkout" ? [] : [ref.metadata?.checkout_ref, ref.subscription?.metadata?.checkout_ref],
    };
  },

  /** Null khi sự kiện không lấy lại gì, sai cấu trúc hoặc thuộc tổ chức khác. */
  claim(scope, type, payload) {
    const data = PolarEvent.safeParse(payload).data?.data;
    switch (polarResource(type)) {
      case "refund": {
        const refund = PolarRefund.safeParse(data).data;
        if (refund?.organization_id !== scope.organizationId || refund.status !== "succeeded" || refund.amount <= 0) return null;
        return { on: "adjustment", kind: "refund", polarId: refund.id, polarOrderId: refund.order_id, modified: stamp(refund) };
      }
      case "dispute": {
        const dispute = PolarDispute.safeParse(data).data;
        if (dispute?.customer.organization_id !== scope.organizationId) return null;
        if (!DISPUTE_OPEN.has(dispute.status) && !DISPUTE_LOST.has(dispute.status)) return null;
        return { on: "adjustment", kind: "dispute", polarId: dispute.id, polarOrderId: dispute.order_id, modified: stamp(dispute) };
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
  },
};
