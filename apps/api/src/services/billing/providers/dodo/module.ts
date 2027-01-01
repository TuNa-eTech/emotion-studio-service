import type { BillingEnvironment } from "@app-hub/contracts";
import { z } from "zod";
import { stamp } from "../keys.ts";
import { type Change, DISPUTE_LOST, DISPUTE_OPEN, type ProviderModule } from "../types.ts";
import { disputeStatus, endedAt } from "./convert.ts";
import { DodoSubscription } from "./payloads.ts";

/** Loại mục của một sự kiện, hoặc null khi không liên quan tới tiền đã thu. Thanh toán hỏng không phải là đơn. */
export function dodoResource(type: string): Change["resource"] | null {
  if (type === "payment.succeeded") return "order";
  const name = type.split(".")[0] ?? "";
  return name === "subscription" || name === "refund" || name === "dispute" ? name : null;
}

const Reference = z.object({
  business_id: z.string().optional(),
  payment_id: z.string().optional(),
  subscription_id: z.string().nullish(),
  refund_id: z.string().optional(),
  dispute_id: z.string().optional(),
  checkout_session_id: z.string().nullish(),
  metadata: z.object({ checkout_ref: z.unknown().optional() }).nullish(),
});

/** Chỉ nhận địa chỉ thuộc Dodo. Trang thử có nhãn `test` (test.checkout, test.customer), trang thật thì không. */
export function assertDodoUrl(url: string, environment: BillingEnvironment): string {
  const { protocol, hostname, username, password, port } = new URL(url);
  const labels = hostname.split(".");
  const dodo = hostname.endsWith(".dodopayments.com");
  const test = labels.includes("test");
  if (!dodo || protocol !== "https:" || port || username || password || test === (environment === "production")) {
    throw new Error(`Dodo Payments trả về địa chỉ không thuộc ${environment}`);
  }
  return url;
}

const Payload = z.object({ timestamp: z.string(), data: z.unknown() });
const Refund = z.object({ refund_id: z.string(), payment_id: z.string(), status: z.string() });
const Dispute = z.object({ dispute_id: z.string(), payment_id: z.string(), dispute_status: z.string() });

export const dodoModule: ProviderModule = {
  id: "dodo",
  name: "Dodo Payments",
  assertUrl: (url, environment) => assertDodoUrl(url, environment),

  references(scope, type, data) {
    const resource = dodoResource(type);
    const ref = Reference.safeParse(data).data;
    if (!resource || !ref || (ref.business_id !== undefined && ref.business_id !== scope.organizationId)) return null;
    const id = {
      order: ref.payment_id,
      subscription: ref.subscription_id,
      refund: ref.refund_id,
      dispute: ref.dispute_id,
      checkout: null,
    }[resource];
    if (!id) return null;
    return {
      id,
      resource,
      orderId: ref.payment_id,
      checkoutIds: [ref.checkout_session_id],
      refs: [ref.metadata?.checkout_ref],
      subscriptionId: ref.subscription_id,
    };
  },

  /** Mốc của yêu cầu là lúc Dodo tạo sự kiện. Mục đã đọc lại qua API sau lúc đó thì không còn gì để khóa. */
  claim(_scope, type, payload) {
    const event = Payload.safeParse(payload).data;
    if (!event) return null;
    const modified = stamp({ created_at: event.timestamp, modified_at: null });
    switch (dodoResource(type)) {
      case "refund": {
        const refund = Refund.safeParse(event.data).data;
        if (refund?.status !== "succeeded") return null;
        return { on: "adjustment", kind: "refund", polarId: refund.refund_id, polarOrderId: refund.payment_id, modified };
      }
      case "dispute": {
        const dispute = Dispute.safeParse(event.data).data;
        const status = dispute && disputeStatus(dispute.dispute_status);
        if (!dispute || !status || (!DISPUTE_OPEN.has(status) && !DISPUTE_LOST.has(status))) return null;
        return { on: "adjustment", kind: "dispute", polarId: dispute.dispute_id, polarOrderId: dispute.payment_id, modified };
      }
      case "subscription": {
        const subscription = DodoSubscription.safeParse(event.data).data;
        const userId = subscription?.metadata["user_ref"];
        const ended = subscription && endedAt(subscription, event.timestamp);
        if (!subscription || typeof userId !== "string" || !ended || new Date(ended) > new Date()) return null;
        return {
          on: "subscription",
          polarSubscriptionId: subscription.subscription_id,
          modified,
          customerId: subscription.customer.customer_id,
          userId,
          endedAt: new Date(ended),
        };
      }
      default:
        return null;
    }
  },
};
