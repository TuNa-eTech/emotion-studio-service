import type { BillingOffer, BillingPlans, BillingProviderCard, BillingProviderCheck, CheckoutSession, PortalSession } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bindLedger } from "../src/services/billing/ledger.ts";
import { billingLedger } from "../src/services/core-runtime.ts";
import {
  api,
  buy,
  deliver,
  givePro,
  mockPolar,
  newCheckout,
  offersOf,
  offerValues,
  onlyOrder,
  openWorkerShop,
  ordersOf,
  replay,
} from "./billing-helpers.ts";
import { ACCOUNT, API_KEY, connectDodo, deliverDodo, FakeDodo, openCheckout, openDodoShop, sessionOf, useMasterKey, WEBHOOK_SECRET } from "./dodo-helpers.ts";
import { proOrder, renewalOrder, subscription } from "./fixtures/polar-events.ts";
import { admin, createTestApp, publicFetch } from "./helpers.ts";

/** Một máy chủ giả trả lời cho cả hai cổng, theo tên miền. */
function both(dodo: FakeDodo, polarHandlers: Parameters<typeof mockPolar>[0] = {}) {
  const polar = mockPolar(polarHandlers);
  const answerPolar = vi.mocked(globalThis.fetch).getMockImplementation();
  polar.restore();
  const spy = dodo.listen();
  const answerDodo = spy.getMockImplementation();
  spy.mockImplementation((input, init) => {
    const { hostname } = new URL(input instanceof Request ? input.url : String(input));
    const answer = hostname.endsWith("polar.sh") ? answerPolar : answerDodo;
    if (!answer) throw new Error("no fake server");
    return answer(input, init);
  });
  return polar;
}

const cards = (slug: string) => admin<BillingProviderCard[]>("GET", `/apps/${slug}/billing/providers`);
const cardOf = async (slug: string, id: string) => (await cards(slug)).find((card) => card.id === id);
const switchTo = (slug: string, provider: string, status = 200) =>
  admin<BillingProviderCard[]>("PUT", `/apps/${slug}/billing/active-provider`, { provider, reason: "Đổi cổng thử" }, status);
const actions = async (slug: string) =>
  (
    await env.DB.prepare("SELECT action, detail FROM billing_audit WHERE appId=(SELECT id FROM apps WHERE slug=?) ORDER BY createdAt, rowid")
      .bind(slug)
      .all<{ action: string; detail: string }>()
  ).results;

beforeAll(() => {
  useMasterKey();
  bindLedger(billingLedger);
});
afterEach(async () => {
  vi.restoreAllMocks();
});
const forget = () =>
  env.DB.batch([env.DB.prepare("DELETE FROM billing_offer_products"), env.DB.prepare("DELETE FROM billing_connections")]);

describe("connecting a provider", () => {
  it("checks the key with Dodo, seals it and never returns it", async () => {
    await forget();
    const slug = await createTestApp();
    const dodo = new FakeDodo();
    dodo.listen();
    expect(await cardOf(slug, "dodo")).toMatchObject({ state: "disconnected", missing: ["key", "webhook", "offer"], accountId: null });
    await connectDodo(slug, { apiKey: "dodo_live_real_money_key" }, 422);
    expect(dodo.calls).toHaveLength(0);
    await connectDodo(slug, { reason: `khóa là ${API_KEY}` }, 422);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await connectDodo(slug, { apiKey: "dodo_test_wrong_key_000" }, 503);
    expect(await cardOf(slug, "dodo")).toMatchObject({ state: "disconnected" });

    const card = await connectDodo(slug, { webhookSecret: undefined });
    expect(card).toMatchObject({ state: "incomplete", accountId: ACCOUNT, fingerprint: "••••0001", missing: ["webhook", "offer"], selected: false });
    const row = await env.DB.prepare("SELECT * FROM billing_connections").first();
    expect(JSON.stringify([row, card, await actions(slug)])).not.toContain(API_KEY);

    // Máy local không có địa chỉ công khai để Dodo gọi tới.
    await admin("POST", `/apps/${slug}/billing/providers/dodo/webhook`, { reason: "Tạo webhook" }, 422);
    expect(await connectDodo(slug)).toMatchObject({ missing: ["offer"] });
    expect(await admin<BillingProviderCheck>("POST", `/apps/${slug}/billing/providers/dodo/check`)).toMatchObject({ ok: true, problems: [] });
    await admin("PUT", `/apps/${slug}/billing/providers/polar/key`, { apiKey: "polar_oat_from_cms", reason: "Thử sửa Polar" }, 422);
  });

  it("creates one webhook, reuses it, and stores the secret it reads back", async () => {
    await forget();
    const slug = await createTestApp();
    const dodo = new FakeDodo();
    dodo.listen();
    await connectDodo(slug, { webhookSecret: undefined });
    const origin = env.API_ORIGIN;
    const bindings = env as Env & { API_ORIGIN: string };
    bindings.API_ORIGIN = "https://api.example.com";
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const card = await admin<BillingProviderCard>("POST", `/apps/${slug}/billing/providers/dodo/webhook`, { reason: "Tạo webhook" });
        expect(card).toMatchObject({ missing: ["offer"], webhookUrl: "https://api.example.com/v1/webhooks/dodo" });
      }
      expect([...dodo.webhooks.values()]).toMatchObject([{ url: "https://api.example.com/v1/webhooks/dodo", disabled: false }]);
      expect(JSON.stringify(await env.DB.prepare("SELECT * FROM billing_connections").first())).not.toContain(WEBHOOK_SECRET);
      const [id = ""] = dodo.webhooks.keys();
      dodo.change(dodo.webhooks, id, { disabled: true, filter_types: ["payment.succeeded"] });
      const check = await admin<BillingProviderCheck>("POST", `/apps/${slug}/billing/providers/dodo/check`);
      expect(check.ok).toBe(false);
      expect(check.problems.join()).toMatch(/đang tắt.*refund\.succeeded/);
    } finally {
      bindings.API_ORIGIN = origin;
    }
    // Khóa vừa đọc về phải kiểm tra được chữ ký thật.
    await deliverDodo("payment.succeeded", { payment_id: "pay_unknown", business_id: ACCOUNT });
  });

  it("is closed, not broken, when the stored key cannot be opened", async () => {
    await forget();
    const dodo = new FakeDodo();
    dodo.listen();
    const shop = await openDodoShop();
    expect(await offersOf(shop)).toMatchObject({ provider: "dodo" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Bản mã bị chép sang chỗ khác hoặc AI_MASTER_KEY đã đổi.
    useMasterKey();
    expect(await cardOf(shop.slug, "dodo")).toMatchObject({ state: "disconnected", missing: ["key", "webhook"], accountId: ACCOUNT });
    await openCheckout(shop, { kind: "pro" }, 503);
    expect((await publicFetch("/v1/webhooks/dodo", { method: "POST", body: "{}" })).status).toBe(404);
  });

  it("refuses a key of another account once Dodo orders exist", async () => {
    await forget();
    const dodo = new FakeDodo();
    dodo.listen();
    const shop = await openDodoShop();
    dodo.account = "bus_second";
    expect(await connectDodo(shop.slug)).toMatchObject({ accountId: "bus_second", missing: ["products"] });
    dodo.account = ACCOUNT;
    await connectDodo(shop.slug);
    const again = await openDodoShop();
    await givePro(again);
    const session = await openCheckout(again, { kind: "topup", units: 5 });
    await deliverDodo("payment.succeeded", dodo.pay(sessionOf(session)).payment);
    dodo.account = "bus_second";
    await connectDodo(again.slug, {}, 422);
    expect(await cardOf(again.slug, "dodo")).toMatchObject({ accountId: ACCOUNT, state: "active", orders: 1 });
  });
});

describe("offer products", () => {
  it("creates matching products and blocks a product whose price differs", async () => {
    await forget();
    const dodo = new FakeDodo();
    dodo.listen();
    const shop = await openDodoShop();
    const path = `/apps/${shop.slug}/billing/offers/${shop.offer.id}`;
    const products = [...dodo.products.values()];
    expect(products).toMatchObject([
      { price: { type: "recurring_price", price: 999, tax_inclusive: false, purchasing_power_parity: false, subscription_period_count: 20 } },
      { price: { type: "one_time_price", price: 100, pay_what_you_want: false } },
    ]);
    expect(await admin("POST", `${path}/check`)).toMatchObject({ provider: "dodo", ok: true });

    const link = { ...shop.offer.links[0], feeEstimateBps: 450, feeEstimateFixedCents: 40, reason: "Sửa phí" };
    const body = { proProductId: link.proProductId, topUpProductId: link.topUpProductId, feeEstimateBps: 450, feeEstimateFixedCents: 40, reason: "Sửa phí" };
    expect((await admin<BillingOffer>("PUT", `${path}/providers/dodo`, body)).links).toMatchObject([{ feeEstimateBps: 450 }]);

    const wrong = dodo.product({ price: { ...(products[0]?.["price"] as object), price: 1299, purchasing_power_parity: true } });
    const refused = await admin<{ error: { message: string } }>("PUT", `${path}/providers/dodo`, { ...body, proProductId: wrong["product_id"] }, 422);
    expect(refused.error.message).toMatch(/sức mua.*1299 cent/);
    expect(await cardOf(shop.slug, "dodo")).toMatchObject({ state: "active" });
  });

  it("copies the products into the next draft but asks for a new check", async () => {
    await forget();
    const dodo = new FakeDodo();
    dodo.listen();
    const shop = await openDodoShop();
    const values = offerValues({ proProductId: null, topUpProductId: null, proPriceCents: 1299 });
    const draft = await admin<BillingOffer>("POST", `/apps/${shop.slug}/billing/offers`, { values, reason: "Tăng giá" }, 201);
    expect(draft.links).toMatchObject([{ proProductId: shop.offer.links[0]?.proProductId, checkedAt: null }]);
    const path = `/apps/${shop.slug}/billing/offers/${draft.id}`;
    const refused = await admin<{ error: { message: string } }>("POST", `${path}/publish`, { revision: 1, reason: "Công bố" }, 422);
    expect(refused.error.message).toContain("999 cent, cấu hình là 1299 cent");
    expect((await api<{ proPriceCents: number }>(shop, "GET", "/offers")).proPriceCents).toBe(999);
  });
});

describe("switching provider", () => {
  it("needs a connected provider whose products match while sales are open", async () => {
    await forget();
    const dodo = new FakeDodo();
    const shop = await openWorkerShop();
    both(dodo);
    await switchTo(shop.slug, "dodo", 503);
    await connectDodo(shop.slug);
    await switchTo(shop.slug, "dodo", 422);
    expect(await offersOf(shop)).toMatchObject({ enabled: true, provider: "polar" });

    await admin("POST", `/apps/${shop.slug}/billing/offers/${shop.offer.id}/providers/dodo/products`, { reason: "Tạo sản phẩm" });
    expect(await cardOf(shop.slug, "dodo")).toMatchObject({ state: "ready", selected: false });
    expect(await switchTo(shop.slug, "dodo")).toMatchObject([
      { id: "polar", selected: false },
      { id: "dodo", selected: true, state: "active" },
    ]);
    expect(await openCheckout(shop, { kind: "pro" })).toMatchObject({ provider: "dodo" });
    expect((await actions(shop.slug)).filter(({ action }) => action === "provider.switch")).toHaveLength(1);
    // Quay lại Polar cũng chỉ là một lần bấm.
    await switchTo(shop.slug, "polar");
    expect(await offersOf(shop)).toMatchObject({ enabled: true, provider: "polar" });
  });

  it("keeps serving Polar customers after the switch and never sells them Pro twice", async () => {
    await forget();
    const dodo = new FakeDodo();
    const shop = await openWorkerShop();
    const purchase = await buy(shop, "pro");
    const event = replay(shop, purchase);
    const first = event(proOrder.at(-1));
    await deliver(event(subscription.find(({ data }) => data["status"] === "active")));
    await deliver(first);
    expect(await onlyOrder(shop)).toMatchObject({ provider: "polar", fulfillment: "granted" });

    both(dodo, { "POST /v1/customer-sessions": () => ({ customer_portal_url: "https://sandbox.polar.sh/portal/x" }) });
    await connectDodo(shop.slug);
    await admin("POST", `/apps/${shop.slug}/billing/offers/${shop.offer.id}/providers/dodo/products`, { reason: "Tạo sản phẩm" });
    await switchTo(shop.slug, "dodo");
    expect(await cardOf(shop.slug, "polar")).toMatchObject({ state: "serving", liveSubscriptions: 1, orders: 1 });

    await openCheckout(shop, { kind: "pro" }, 409);
    const topUp = await openCheckout(shop, { kind: "topup", units: 6 });
    await deliverDodo("payment.succeeded", dodo.pay(sessionOf(topUp)).payment);
    expect((await ordersOf(shop)).map(({ provider, kind }) => `${provider}:${kind}`).sort()).toEqual(["dodo:topup", "polar:pro"]);

    const plans = await publicFetch(`/v1/apps/${shop.slug}/billing/plans`);
    expect(await plans.json()).toMatchObject({ provider: "dodo", pastProviders: ["polar"] });

    // Đơn mới nhất ở Dodo, nhưng thuê bao cần quản lý vẫn ở Polar.
    expect(await api<PortalSession>(shop, "POST", "/portal")).toMatchObject({ provider: "polar" });
    await deliver(event(renewalOrder.at(-1)));
    expect((await ordersOf(shop, "&provider=polar")).map(({ fulfillment }) => fulfillment)).toEqual(["granted", "granted"]);
  });

  it("returns an open Polar session to the same request after the switch", async () => {
    await forget();
    const dodo = new FakeDodo();
    const shop = await openWorkerShop();
    await givePro(shop);
    both(dodo, { "POST /v1/checkouts": () => newCheckout() });
    const body = { requestKey: crypto.randomUUID(), kind: "topup", units: 7 };
    const first = await openCheckout<CheckoutSession>(shop, body);
    await connectDodo(shop.slug);
    await admin("POST", `/apps/${shop.slug}/billing/offers/${shop.offer.id}/providers/dodo/products`, { reason: "Tạo sản phẩm" });
    await switchTo(shop.slug, "dodo");
    expect(await openCheckout(shop, body)).toEqual(first);
    expect(await openCheckout(shop, { ...body, requestKey: crypto.randomUUID() })).toMatchObject({ provider: "dodo" });
  });
});

it("publishes the price without sign-in and says who sells it", async () => {
  await forget();
  const dodo = new FakeDodo();
  dodo.listen();
  const shop = await openDodoShop();
  const response = await publicFetch(`/v1/apps/${shop.slug}/billing/plans`);
  expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  expect(await response.json<BillingPlans>()).toEqual({
    onSale: true,
    provider: "dodo",
    providerName: "Dodo Payments",
    currency: "usd",
    proPriceCents: 999,
    proCredits: 2_800_000,
    minTopUpUsd: 5,
    maxTopUpUsd: 1000,
    creditsPerUsd: 200_000,
    pastProviders: [],
  });
  await admin("PUT", `/apps/${shop.slug}/billing/sales`, { enabled: false, reason: "Tạm đóng" });
  expect(await (await publicFetch(`/v1/apps/${shop.slug}/billing/plans`)).json()).toMatchObject({ onSale: false });
  expect((await publicFetch("/v1/apps/none/billing/plans")).status).toBe(404);
});
