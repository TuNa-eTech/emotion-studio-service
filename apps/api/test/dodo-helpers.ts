import type { BillingOffer, BillingProviderCard, CheckoutSession, OfferValues } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { api, newBuyer, offerValues, type Shop } from "./billing-helpers.ts";
import { admin, createTestApp, publicFetch } from "./helpers.ts";

/*
 * Dodo Payments giả, có trạng thái: test đổi trạng thái ở đây rồi gửi webhook, và Worker phải tự đọc lại qua API.
 * Tên trường lấy từ kiểu của SDK 2.70.1. Chưa có bản ghi thật vì tài khoản thử chưa được nối.
 */
export const ACCOUNT = "bus_test_emotion";
export const API_KEY = "dodo_test_only_for_vitest_0001";
export const WEBHOOK_SECRET = "whsec_dGVzdC1vbmx5LWRvZG8td2ViaG9vay1zZWNyZXQh";
const ORIGIN = "https://test.dodopayments.com";
const DAY = 86_400_000;
type Raw = Record<string, unknown>;
const at = (ms = Date.now()) => new Date(ms).toISOString();
const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;

export interface DodoCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Raw;
}

export class FakeDodo {
  account = ACCOUNT;
  key = API_KEY;
  payments = new Map<string, Raw>();
  subscriptions = new Map<string, Raw>();
  refunds = new Map<string, Raw>();
  disputes = new Map<string, Raw>();
  sessions = new Map<string, Raw>();
  products = new Map<string, Raw>();
  webhooks = new Map<string, Raw>();
  calls: DodoCall[] = [];
  /** Trả về phản hồi riêng cho một lần gọi, hoặc undefined để chạy như thường. */
  intercept: (call: DodoCall) => unknown = () => undefined;

  listen() {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      // Polar vẫn được nối ở môi trường test, và đối soát hỏi mọi cổng.
      if (url.hostname.endsWith("polar.sh")) return Response.json({ items: [], pagination: { total_count: 0, max_page: 0 } });
      expect(url.origin).toBe(ORIGIN);
      const text = await request.text();
      const call = { method: request.method, path: url.pathname, query: url.searchParams, body: text ? (JSON.parse(text) as Raw) : {} };
      this.calls.push(call);
      if (request.headers.get("authorization") !== `Bearer ${this.key}`) return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
      const result = this.intercept(call) ?? this.answer(call);
      if (result instanceof Response) return result;
      return result ? Response.json(result) : Response.json({ code: "NOT_FOUND", message: "secret detail" }, { status: 404 });
    });
  }

  private answer({ method, path, query, body }: DodoCall): unknown {
    const [, resource = "", key, action] = path.split("/");
    if (method === "GET" && resource === "brands") return { items: [{ brand_id: id("bnd"), business_id: this.account }] };
    if (method === "POST" && path === "/checkouts") {
      const session = { id: id("cks"), created_at: at(), expires_at: at(Date.now() + DAY), payment_id: null, payment_status: null };
      this.sessions.set(session.id, session);
      return { session_id: session.id, checkout_url: `https://test.checkout.dodopayments.com/session/${session.id}` };
    }
    if (method === "POST" && resource === "customers" && action === "customer-portal")
      return { link: `https://test.customer.dodopayments.com/session/${key}` };
    if (method === "POST" && path === "/products") {
      const product = this.product({ name: body["name"], price: body["price"] as Raw });
      return product;
    }
    if (resource === "webhooks") {
      if (method === "POST") {
        const webhook = { id: id("ep"), ...body };
        this.webhooks.set(webhook.id, webhook);
        return webhook;
      }
      if (method === "PATCH" && key) return this.change(this.webhooks, key, body);
      if (action === "secret") return this.webhooks.has(key ?? "") ? { secret: WEBHOOK_SECRET } : undefined;
      if (!key) return { data: query.get("iterator") ? [] : [...this.webhooks.values()], done: true, iterator: null, prev_iterator: null };
    }
    const store = {
      payments: this.payments,
      subscriptions: this.subscriptions,
      refunds: this.refunds,
      disputes: this.disputes,
      checkouts: this.sessions,
      products: this.products,
    }[resource];
    if (method !== "GET" || !store) return undefined;
    if (key) return store.get(key);
    const size = Number(query.get("page_size") ?? 10);
    const page = Number(query.get("page_number") ?? 0);
    const found = [...store.values()]
      .filter((item) => !query.get("subscription_id") || item["subscription_id"] === query.get("subscription_id"))
      .filter((item) => resource !== "payments" || !query.get("status") || item["status"] === query.get("status"))
      .filter((item) => resource !== "products" || (query.get("archived") === "true") === (item["archived"] === true))
      .sort((a, b) => String(b["created_at"]).localeCompare(String(a["created_at"])));
    if (query.get("sort_order") === "asc") found.reverse();
    return { items: found.slice(page * size, (page + 1) * size) };
  }

  change(store: Map<string, Raw>, key: string, values: Raw): Raw {
    const next = { ...store.get(key), ...values };
    store.set(key, next);
    return next;
  }

  product({ name = "Emotion", price }: { name?: unknown; price: Raw }): Raw {
    const product = { product_id: id("pdt"), business_id: this.account, name, price, is_recurring: price["type"] === "recurring_price", created_at: at() };
    this.products.set(product.product_id, product);
    return product;
  }

  /** Khách trả tiền xong một phiên. Trả về khoản tiền, và thuê bao nếu là Pro. */
  pay(session: string, values: Raw = {}): { payment: Raw; subscription: Raw | null } {
    const opened = this.calls.findLast(({ path, method }) => method === "POST" && path === "/checkouts");
    if (!opened) throw new Error("no checkout was opened");
    const [line] = opened.body["product_cart"] as { product_id: string; quantity: number }[];
    const price = this.products.get(line?.product_id ?? "")?.["price"] as Raw;
    const metadata = opened.body["metadata"] as Raw;
    const net = Number(price["price"]) * (line?.quantity ?? 1);
    const customer = { customer_id: id("cus"), email: "private@example.com", name: "Private" };
    const pro = price["type"] === "recurring_price";
    const start = Date.now();
    const subscription = pro
      ? {
          subscription_id: id("sub"),
          created_at: at(start),
          status: "active",
          product_id: line?.product_id,
          quantity: 1,
          customer,
          metadata,
          previous_billing_date: at(start),
          next_billing_date: at(start + 30 * DAY),
          cancel_at_next_billing_date: false,
          cancelled_at: null,
          expires_at: at(start + 20 * 365 * DAY),
        }
      : null;
    if (subscription) this.subscriptions.set(subscription.subscription_id, subscription);
    const payment = this.payment({
      total_amount: net + 80,
      tax: 80,
      customer,
      metadata,
      checkout_session_id: session,
      charge_type: pro ? "new" : null,
      subscription_id: subscription?.subscription_id ?? null,
      product_cart: pro ? null : [line],
      service_periods: subscription
        ? [
            {
              subscription_id: subscription.subscription_id,
              starts_at: subscription.previous_billing_date,
              ends_at: subscription.next_billing_date,
              proration_factor: "1",
            },
          ]
        : [],
      ...values,
    });
    this.change(this.sessions, session, { payment_id: payment["payment_id"], payment_status: "succeeded" });
    return { payment, subscription };
  }

  payment(values: Raw): Raw {
    const payment = {
      payment_id: id("pay"),
      business_id: this.account,
      created_at: at(),
      status: "succeeded",
      currency: "USD",
      settlement_currency: "USD",
      settlement_amount: values["total_amount"],
      settlement_fee: null,
      is_multi_subscription: false,
      is_update_payment_method: false,
      refunds: [],
      refund_status: null,
      disputes: [],
      ...values,
    };
    this.payments.set(payment.payment_id, payment);
    return payment;
  }

  refund(payment: Raw, amount: number | null, status = "succeeded"): Raw {
    const key = String(payment["payment_id"]);
    const refund = {
      refund_id: id("ref"),
      business_id: this.account,
      payment_id: key,
      created_at: at(),
      status,
      is_partial: amount !== null,
      amount: amount ?? payment["total_amount"],
      currency: "USD",
      reason: "requested",
      fee: { amount: 100, currency: "USD" },
    };
    this.refunds.set(refund.refund_id, refund);
    if (status === "succeeded") {
      this.change(this.payments, key, {
        refunds: [...((this.payments.get(key)?.["refunds"] as Raw[]) ?? []), refund],
        refund_status: amount === null ? "full" : "partial",
      });
    }
    return refund;
  }

  dispute(payment: Raw, status: string, key?: string): Raw {
    const dispute = {
      dispute_id: key ?? id("dsp"),
      business_id: this.account,
      payment_id: payment["payment_id"],
      created_at: at(),
      dispute_status: status,
      dispute_stage: "dispute",
      amount: String(payment["total_amount"]),
      currency: "USD",
      reason: "fraudulent",
      fee: { amount: 3000, currency: "USD" },
    };
    this.disputes.set(dispute.dispute_id, dispute);
    return dispute;
  }
}

/** Ký và gửi như Dodo gửi: qua route thật, chữ ký thật. */
export async function deliverDodo(
  type: string,
  data: Raw,
  { secret = WEBHOOK_SECRET, account = ACCOUNT, status = 202, timestamp = at(), messageId }: {
    secret?: string;
    account?: string;
    status?: number;
    timestamp?: string;
    messageId?: string;
  } = {},
): Promise<void> {
  const body = JSON.stringify({ business_id: account, type, timestamp, data });
  const headers = await signDodo(body, secret, messageId);
  const response = await publicFetch("/v1/webhooks/dodo", { method: "POST", body, headers });
  expect(response.status, await response.text()).toBe(status);
}

/** Chuẩn Standard Webhooks: khóa là phần base64 sau `whsec_`, khác cách Polar dùng nguyên chuỗi. */
async function signDodo(body: string, secret: string, messageId = id("msg")) {
  const raw = atob(secret.replace("whsec_", ""));
  const seconds = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(raw, (char) => char.charCodeAt(0)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${messageId}.${seconds}.${body}`));
  return { "webhook-id": messageId, "webhook-timestamp": seconds, "webhook-signature": `v1,${new Uint8Array(mac).toBase64()}`, "Content-Type": "application/json" };
}
export const useMasterKey = () => {
  (env as Env & { AI_MASTER_KEY: string }).AI_MASTER_KEY = crypto.getRandomValues(new Uint8Array(32)).toBase64();
};

export const connectDodo = (slug: string, body: Raw = {}, status = 200) =>
  admin<BillingProviderCard>(
    "PUT",
    `/apps/${slug}/billing/providers/dodo/key`,
    { apiKey: API_KEY, webhookSecret: WEBHOOK_SECRET, reason: "Nối Dodo thử", ...body },
    status,
  );

/** Cửa hàng bán qua Dodo từ đầu, không có sản phẩm Polar nào. */
export async function openDodoShop(values: Partial<OfferValues> = {}): Promise<Shop> {
  const slug = await createTestApp();
  await connectDodo(slug);
  const draft = await admin<BillingOffer>(
    "POST",
    `/apps/${slug}/billing/offers`,
    { values: offerValues({ proProductId: null, topUpProductId: null, ...values }), reason: "Bản thử" },
    201,
  );
  await admin("POST", `/apps/${slug}/billing/offers/${draft.id}/providers/dodo/products`, { reason: "Tạo sản phẩm" });
  await admin("PUT", `/apps/${slug}/billing/active-provider`, { provider: "dodo", reason: "Chuyển sang Dodo" });
  const offer = await admin<BillingOffer>("POST", `/apps/${slug}/billing/offers/${draft.id}/publish`, { revision: draft.revision, reason: "Công bố" });
  await admin("PUT", `/apps/${slug}/billing/sales`, { enabled: true, reason: "Mở bán" });
  const app = await env.DB.prepare("SELECT id FROM apps WHERE slug = ?").bind(slug).first<{ id: string }>();
  return { slug, appId: app?.id ?? "", ...(await newBuyer()), offer };
}

export const openCheckout = <T = CheckoutSession>(shop: Shop, body: Raw, status = 200, providers = "?providers=polar,dodo") =>
  api<T>(shop, "POST", `/checkouts${providers}`, { requestKey: crypto.randomUUID(), ...body }, status);
/** Mã phiên bên Dodo của lần mở gần nhất. */
export const sessionOf = ({ url }: CheckoutSession) => url.split("/").at(-1) ?? "";
