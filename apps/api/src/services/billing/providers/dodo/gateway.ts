import type { BillingEnvironment } from "@app-hub/contracts";
import DodoPayments from "dodopayments";
import { AppError } from "../../../../lib/errors.ts";
import { stamp } from "../keys.ts";
import { type Change, type Gateway, type Item, ProviderUnavailable, type Resource } from "../types.ts";
import { dodoClient } from "./client.ts";
import { disputeStatus, type Origin, subscriptionStatus, toDispute, toOrder, toRefund, toSubscription } from "./convert.ts";
import { assertDodoUrl, dodoModule, dodoResource } from "./module.ts";
import { DodoDispute, DodoEvent, DodoPayment, DodoRefund, DodoSubscription } from "./payloads.ts";
import { checkProducts, createProducts, listProducts } from "./products.ts";

export interface DodoConfig {
  environment: BillingEnvironment;
  /** `business_id` của tài khoản Dodo. */
  organizationId: string;
  apiKey: string | null;
  webhookSecret: string | null;
}

const NAME = dodoModule.name;
const PAGE_SIZE = 100;
const SESSION_MINUTES = 24 * 60;
const DAY_MS = 86_400_000;
const TYPE: Record<Resource, string> = {
  orders: "payment.succeeded",
  subscriptions: "subscription.updated",
  refunds: "refund.updated",
  disputes: "dispute.updated",
};

/** Khách đang xác thực thẻ hoặc ngân hàng đang xử lý thì khoản tiền vẫn có thể về sau khi phiên hết hạn. */
const WAITING = new Set(["requires_customer_action", "requires_merchant_action", "requires_confirmation", "requires_capture"]);

const now = () => stamp({ created_at: new Date().toISOString(), modified_at: null });
// Cùng một trạng thái chỉ vào hộp thư một lần mỗi ngày, kể cả khi đọc lại mà vẫn lệch.
const version = (...parts: unknown[]) => [...parts.map((part) => part ?? "none"), new Date().toISOString().slice(0, 10)].join(":");

/** Chỉ giữ các mã để tìm chủ. Nội dung đầy đủ được đọc lại lúc xử lý, không lưu email và địa chỉ của khách. */
function orderItem(raw: DodoPayments.PaymentListResponse | DodoPayments.Payment): Item {
  const { payment_id, subscription_id, checkout_session_id, metadata, refund_status } = raw;
  const fee = "settlement_fee" in raw && raw.settlement_currency === "USD" ? raw.settlement_fee : null;
  return {
    id: payment_id,
    createdAt: raw.created_at,
    data: { payment_id, subscription_id, checkout_session_id, metadata },
    version: version(refund_status, fee),
    known: ({ feeCents, refundedCents = 0, netCents = 0 }) => {
      if (fee != null && feeCents == null) return false;
      if (refund_status === "full") return refundedCents >= netCents;
      return refund_status === "partial" ? refundedCents > 0 : refundedCents === 0;
    },
  };
}
function subscriptionItem(raw: DodoPayments.Subscription | DodoPayments.SubscriptionListResponse): Item {
  const { subscription_id, metadata, status, next_billing_date, cancel_at_next_billing_date } = raw;
  return {
    id: subscription_id,
    createdAt: raw.created_at,
    data: { subscription_id, metadata },
    version: version(status, next_billing_date, cancel_at_next_billing_date),
    known: (local) =>
      local.status === subscriptionStatus(status) &&
      local.cancelAtPeriodEnd === cancel_at_next_billing_date &&
      local.periodEnd?.getTime() === Date.parse(next_billing_date),
  };
}
const refundItem = (raw: DodoPayments.RefundListItem | DodoPayments.Refund): Item => ({
  id: raw.refund_id,
  createdAt: raw.created_at,
  data: { refund_id: raw.refund_id, payment_id: raw.payment_id, status: raw.status },
  version: version(raw.status),
  known: ({ status }) => status === raw.status,
});
const disputeItem = (raw: DodoPayments.DisputeListResponse | DodoPayments.GetDispute): Item => ({
  id: raw.dispute_id,
  createdAt: raw.created_at,
  data: { dispute_id: raw.dispute_id, payment_id: raw.payment_id, dispute_status: raw.dispute_status },
  version: version(raw.dispute_status),
  known: ({ status }) => status === disputeStatus(raw.dispute_status),
});

export function dodoGateway(config: DodoConfig): Gateway {
  const { environment, organizationId, apiKey, webhookSecret } = config;
  const connected = apiKey ? dodoClient(apiKey, environment) : null;
  const client = () => {
    if (!connected) throw new ProviderUnavailable(NAME);
    return connected;
  };

  const readPayment = async (id: string) => {
    const payment = DodoPayment.parse(await client().payments.retrieve(id));
    if (payment.payment_id !== id || payment.business_id !== organizationId) throw new Error("dodo returned another payment");
    return payment;
  };
  const readSubscription = async (id: string) => {
    const subscription = DodoSubscription.parse(await client().subscriptions.retrieve(id));
    if (subscription.subscription_id !== id) throw new Error("dodo returned another subscription");
    return subscription;
  };

  /** Lần gia hạn hoặc thuê bao không mang mã của mình thì lấy từ khoản tiền đầu tiên của chính thuê bao đó. */
  const originOf = async (subscriptionId: string | null, ...known: Record<string, unknown>[]): Promise<Origin> => {
    const metadata = Object.assign({}, ...known) as Record<string, unknown>;
    if (!subscriptionId || (metadata["checkout_ref"] && metadata["user_ref"])) return { metadata, checkoutId: null };
    const { items } = await client().payments.list({
      subscription_id: subscriptionId,
      status: "succeeded",
      sort_order: "asc",
      page_size: 10,
    });
    const first = items.find((item) => item.checkout_session_id || item.metadata["checkout_ref"]);
    return { metadata: { ...first?.metadata, ...metadata }, checkoutId: first?.checkout_session_id ?? null };
  };

  const order = async (payment: DodoPayment, at: string): Promise<Extract<Change, { resource: "order" }>> => {
    const id = payment.subscription_id ?? null;
    const subscription = id ? await readSubscription(id) : null;
    const origin = await originOf(id, subscription?.metadata ?? {}, payment.metadata);
    return { resource: "order", value: toOrder(payment, subscription, origin, at) };
  };
  /** Đổi cách thanh toán chỉ xác minh thẻ, không bán gì. */
  const isSale = (payment: DodoPayment) => payment.status === "succeeded" && !payment.is_update_payment_method;

  const subscription = async (id: string, at: string): Promise<Extract<Change, { resource: "subscription" }> | null> => {
    const found = await readSubscription(id);
    // Khách bỏ dở lúc nhập thẻ cũng tạo ra thuê bao `pending`. Chưa trả tiền thì chưa phải thuê bao của ai.
    if (found.status === "pending") return null;
    return { resource: "subscription", value: toSubscription(found, await originOf(id, found.metadata), organizationId, at) };
  };

  return {
    provider: "dodo",
    environment,
    organizationId,
    name: NAME,
    canCall: connected !== null,
    canReceive: webhookSecret !== null,

    async verify(headers, body) {
      if (!webhookSecret) throw new AppError("forbidden", "Chữ ký không hợp lệ");
      let content: unknown;
      try {
        // SDK kiểm tra chữ ký trên chuỗi gốc rồi mới đọc JSON. Kiểm tra chữ ký không cần khóa API.
        content = new DodoPayments({ bearerToken: "unused", logLevel: "off" }).webhooks.unwrap(body, {
          headers: {
            "webhook-id": headers.get("webhook-id") ?? "",
            "webhook-signature": headers.get("webhook-signature") ?? "",
            "webhook-timestamp": headers.get("webhook-timestamp") ?? "",
          },
          key: webhookSecret,
        });
      } catch (error) {
        if (error instanceof SyntaxError) throw new AppError("bad_request", "Nội dung không hợp lệ");
        throw new AppError("forbidden", "Chữ ký không hợp lệ");
      }
      const event = DodoEvent.safeParse(content);
      if (!event.success) throw new AppError("bad_request", "Nội dung không hợp lệ");
      const { type, data, business_id } = event.data;
      if (business_id !== organizationId || !dodoResource(type)) return null;
      return { type, data };
    },

    /**
     * Webhook của Dodo không ghi mốc sửa và có thể đến lộn thứ tự, nên sự kiện chỉ báo "mục này vừa đổi".
     * Số tiền và trạng thái luôn đọc lại qua API. `at` lấy trước khi đọc: đọc sau thì mốc cũng sau.
     */
    async resolve({ type, body }) {
      const { data, timestamp } = DodoEvent.parse(JSON.parse(body));
      const ref = dodoModule.references({ provider: "dodo", environment, organizationId }, type, data);
      if (!ref) return [];
      const read = now();
      const signed = stamp({ created_at: timestamp, modified_at: null });
      // Đồng hồ hai bên lệch nhau thì mốc của bản vừa đọc vẫn không được cũ hơn chính sự kiện.
      const at = read > signed ? read : signed;
      if (ref.resource === "subscription") {
        const change = await subscription(ref.id, at);
        return change ? [change] : [];
      }
      if (!ref.orderId) return [];
      if (ref.resource === "order") {
        const payment = await readPayment(ref.orderId);
        return isSale(payment) ? [await order(payment, at)] : [];
      }
      const adjustment: Change[] = [];
      let payment: DodoPayment;
      if (ref.resource === "refund") {
        const refund = DodoRefund.parse(await client().refunds.retrieve(ref.id));
        payment = await readPayment(refund.payment_id);
        adjustment.push({ resource: "refund", value: toRefund(refund, payment, at) });
      } else {
        const dispute = DodoDispute.parse(await client().disputes.retrieve(ref.id));
        payment = await readPayment(dispute.payment_id);
        adjustment.push({ resource: "dispute", value: toDispute(dispute, payment, organizationId, at) });
      }
      // Dodo không báo riêng khi đơn đổi vì hoàn tiền, nên áp luôn bản mới của đơn. Đơn đi trước vì lần hoàn dựa vào nó.
      return isSale(payment) ? [await order(payment, at), ...adjustment] : [];
    },

    async fetch(resource, id) {
      const at = now();
      if (resource === "order") return order(await readPayment(id), at);
      const found = await subscription(id, at);
      if (!found) throw new Error("dodo subscription is still pending");
      return found;
    },

    async list(resource, page) {
      // Trang của Dodo đếm từ 0.
      const query = { page_number: page - 1, page_size: PAGE_SIZE };
      const read = async (): Promise<{ raw: unknown[]; items: Item[] }> => {
        switch (resource) {
          case "orders": {
            const { items: raw } = await client().payments.list({ ...query, status: "succeeded" });
            // Lần đổi thẻ cũng là một khoản tiền, nhưng 0 đồng.
            return { raw, items: raw.filter(({ total_amount }) => total_amount > 0).map(orderItem) };
          }
          case "subscriptions": {
            const { items: raw } = await client().subscriptions.list(query);
            return { raw, items: raw.filter(({ status }) => status !== "pending").map(subscriptionItem) };
          }
          case "refunds": {
            const { items: raw } = await client().refunds.list(query);
            return { raw, items: raw.map(refundItem) };
          }
          case "disputes": {
            const { items: raw } = await client().disputes.list(query);
            return { raw, items: raw.map(disputeItem) };
          }
        }
      };
      const { raw, items } = await read();
      return { items, last: raw.length < PAGE_SIZE };
    },

    async find(resource, ids) {
      const items: Item[] = [];
      for (const id of ids) {
        if (resource === "orders") items.push(orderItem(await client().payments.retrieve(id)));
        else if (resource === "subscriptions") items.push(subscriptionItem(await client().subscriptions.retrieve(id)));
        else if (resource === "refunds") items.push(refundItem(await client().refunds.retrieve(id)));
        else items.push(disputeItem(await client().disputes.retrieve(id)));
      }
      return items;
    },

    async findSubscription(id) {
      const at = now();
      const raw = await client().subscriptions.retrieve(id);
      const found = DodoSubscription.parse(raw);
      return { item: subscriptionItem(raw), value: toSubscription(found, await originOf(id, found.metadata), organizationId, at) };
    },

    wrap(resource, { data }) {
      const type = TYPE[resource];
      return { type, body: JSON.stringify({ type, timestamp: new Date().toISOString(), business_id: organizationId, data }) };
    },

    async getCheckout(id) {
      const at = now();
      const { created_at, expires_at, payment_status, ...session } = await client().checkoutSessions.retrieve(id);
      const waiting = WAITING.has(payment_status ?? "");
      return {
        id: session.id,
        created_at,
        modified_at: at,
        // Thẻ bị từ chối thì khách vẫn thử lại được trong cùng phiên, nên phiên còn mở cho tới khi hết hạn.
        status: payment_status === "succeeded" ? "succeeded" : payment_status === "processing" ? "confirmed" : "open",
        organization_id: organizationId,
        expires_at: waiting ? new Date(Date.parse(expires_at) + DAY_MS).toISOString() : expires_at,
        metadata: {},
      };
    },

    async createCheckout({ ref, user, productId, kind, units, minUnits, returnUrl }) {
      const created = new Date();
      const session = await client()
        .checkoutSessions.create({
          // Trang của Dodo không cho khách đổi số lượng. App không gửi số tiền thì nạp mức tối thiểu.
          product_cart: [{ product_id: productId, quantity: kind === "topup" ? (units ?? minUnits ?? 1) : 1 }],
          // Dodo ghép khách theo email. Khóa email đã xác minh để không ai gắn đơn của mình vào khách khác.
          customer: { email: user.email },
          billing_currency: "USD",
          metadata: { checkout_ref: ref, user_ref: user.id },
          return_url: returnUrl,
          session_expires_in_minutes: SESSION_MINUTES,
          feature_flags: {
            allow_currency_selection: false,
            allow_discount_code: false,
            allow_customer_editing_email: false,
          },
        })
        .catch((error: unknown) => {
          const code = error instanceof DodoPayments.APIError ? (error.error as { code?: unknown } | undefined)?.code : null;
          if (code === "CART_AMOUNT_EXCEEDS_LIMIT")
            throw new AppError("invalid_state", "Số tiền vượt mức cho phép của một lần thanh toán. Hãy nạp ít hơn.");
          throw error;
        });
      if (!session.checkout_url || !session.session_id) throw new Error("dodo returned no checkout url");
      return {
        url: assertDodoUrl(session.checkout_url, environment),
        checkout: {
          id: session.session_id,
          created_at: created.toISOString(),
          modified_at: null,
          status: "open",
          organization_id: organizationId,
          expires_at: new Date(created.getTime() + SESSION_MINUTES * 60_000).toISOString(),
          metadata: { checkout_ref: ref },
        },
      };
    },

    async createPortal(customerId, returnUrl) {
      const { link } = await client().customers.customerPortal.create(customerId, { return_url: returnUrl });
      return assertDodoUrl(link, environment);
    },

    listProducts: () => listProducts(client()),
    checkProducts: (ids, values) => checkProducts(client(), organizationId, ids, values),
    createProducts: (values, label) => createProducts(client(), values, label),
  };
}
