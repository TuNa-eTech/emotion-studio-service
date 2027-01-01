import type {
  BillingEvent,
  BillingIssue,
  BillingOverview,
  BillingSubscription,
  PortalSession,
  ReconcileResult,
  SalesReport,
} from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api, checkoutOf, givePro, newBuyer, offersOf, onlyOrder, ordersOf, type Shop } from "./billing-helpers.ts";
import { and, eq, inArray } from "drizzle-orm";
import { createDb } from "../src/db/client.ts";
import { creditAccounts, creditLots } from "../src/db/schema/index.ts";
import { bindLedger } from "../src/services/billing/ledger.ts";
import { billingLedger } from "../src/services/core-runtime.ts";
import { assertDodoUrl } from "../src/services/billing/providers/dodo/module.ts";
import { ACCOUNT, deliverDodo, FakeDodo, openCheckout, openDodoShop, sessionOf, useMasterKey } from "./dodo-helpers.ts";
import { admin } from "./helpers.ts";

const dodo = new FakeDodo();
let shop: Shop;
beforeAll(async () => {
  useMasterKey();
  bindLedger(billingLedger);
  const spy = dodo.listen();
  shop = await openDodoShop();
  spy.mockRestore();
});
beforeEach(async () => {
  shop = { ...shop, ...(await newBuyer()) };
  dodo.calls = [];
  dodo.intercept = () => undefined;
  dodo.listen();
});
afterEach(() => void vi.restoreAllMocks());

const db = createDb(env.DB);
/** Lô đã mua trong ví thật, không lấy phần cấp tay. */
const lotsOf = async (target: Shop) =>
  (
    await db
      .select({ lot: creditLots })
      .from(creditLots)
      .innerJoin(creditAccounts, eq(creditAccounts.id, creditLots.accountId))
      .where(
        and(
          eq(creditAccounts.appId, target.appId),
          eq(creditAccounts.userId, target.user.id),
          inArray(creditLots.source, ["pro", "topup"]),
        ),
      )
  ).map(({ lot }) => lot);
const days = (count: number) => new Date(Date.now() + count * 86_400_000).toISOString();
const issues = () => admin<BillingIssue[]>("GET", `/apps/${shop.slug}/billing/issues`);
const subscriptionsOf = async () =>
  (await admin<BillingSubscription[]>("GET", `/apps/${shop.slug}/billing/subscriptions`)).filter(({ user }) => user?.id === shop.user.id);
const reconcile = () => admin<ReconcileResult>("POST", `/apps/${shop.slug}/billing/reconcile`, { reason: "Đối soát thử" });

async function buyPro() {
  const session = await openCheckout(shop, { kind: "pro" });
  return { session, ...dodo.pay(sessionOf(session)) };
}
async function buyTopUp(units: number) {
  await givePro(shop);
  const session = await openCheckout(shop, { kind: "topup", units });
  return { session, ...dodo.pay(sessionOf(session)) };
}

describe("checkout", () => {
  it("sells through Dodo without any Polar product and sends prices from the server", async () => {
    expect(shop.offer).toMatchObject({ status: "published", values: { proProductId: null }, links: [{ provider: "dodo" }] });
    const session = await openCheckout(shop, { kind: "pro" });
    expect(session).toMatchObject({ provider: "dodo", url: expect.stringMatching(/^https:\/\/test\.checkout\.dodopayments\.com\//) });
    expect(dodo.calls.at(-1)?.body).toMatchObject({
      product_cart: [{ product_id: shop.offer.links[0]?.proProductId, quantity: 1 }],
      customer: { email: shop.user.email },
      billing_currency: "USD",
      metadata: { checkout_ref: session.id, user_ref: shop.user.id },
      return_url: `${env.SITE_ORIGIN}/profile/?checkout=${session.id}`,
      feature_flags: { allow_currency_selection: false, allow_discount_code: false, allow_customer_editing_email: false },
    });
    await givePro(shop);
    await openCheckout(shop, { kind: "topup", units: 12 });
    expect(dodo.calls.at(-1)?.body["product_cart"]).toEqual([{ product_id: shop.offer.links[0]?.topUpProductId, quantity: 12 }]);
    // Trang của Dodo không cho chọn số lượng, nên không gửi số tiền nghĩa là mức tối thiểu.
    await openCheckout(shop, { kind: "topup" });
    expect(dodo.calls.at(-1)?.body["product_cart"]).toMatchObject([{ quantity: 5 }]);
  });

  it("keeps an old app, which only opens Polar, out of a Dodo checkout", async () => {
    expect(await offersOf(shop)).toMatchObject({ enabled: false, provider: "dodo", proPriceCents: 999 });
    expect(await api(shop, "GET", "/offers?providers=polar,dodo,later")).toMatchObject({ enabled: true, providerName: "Dodo Payments" });
    expect(await openCheckout(shop, { kind: "pro" }, 503, "")).toMatchObject({ error: { message: expect.stringContaining("cập nhật") } });
    expect(dodo.calls).toHaveLength(0);
  });

  it("frees Pro only when Dodo says the last session was never paid", async () => {
    const first = await openCheckout(shop, { kind: "pro" });
    expect(await openCheckout(shop, { kind: "pro" })).toEqual(first);
    const key = sessionOf(first);
    await env.DB.prepare("UPDATE billing_checkouts SET expiresAt=? WHERE id=?").bind(Date.now() - 1000, first.id).run();

    // Ngân hàng còn đang xác thực: tiền vẫn có thể về, nên chưa cho mua lần hai.
    dodo.change(dodo.sessions, key, { expires_at: days(-0.01), payment_status: "requires_customer_action" });
    await openCheckout(shop, { kind: "pro" }, 409);
    dodo.intercept = ({ method, path }) => (method === "GET" && path.startsWith("/checkouts/") ? new Response("{}", { status: 400 }) : undefined);
    await openCheckout(shop, { kind: "pro" }, 409);

    dodo.intercept = () => undefined;
    dodo.change(dodo.sessions, key, { payment_status: "failed" });
    expect((await openCheckout(shop, { kind: "pro" })).id).not.toBe(first.id);
  });

  it("explains an amount above the Dodo limit and never leaks the response", async () => {
    await givePro(shop);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    dodo.intercept = ({ path }) =>
      path === "/checkouts" ? Response.json({ code: "CART_AMOUNT_EXCEEDS_LIMIT", message: shop.user.email }, { status: 422 }) : undefined;
    expect(await openCheckout(shop, { kind: "topup", units: 900 }, 422)).toMatchObject({ error: { message: expect.stringContaining("nạp ít hơn") } });
    dodo.intercept = ({ path }) => (path === "/checkouts" ? Response.json({ message: shop.user.email }, { status: 403 }) : undefined);
    await openCheckout(shop, { kind: "topup", units: 9 }, 503);
    expect(JSON.stringify(log.mock.calls)).toContain("Dodo Payments HTTP 403");
    expect(JSON.stringify(log.mock.calls)).not.toContain(shop.user.email);
  });

  it("refuses a checkout page outside the Dodo test domain", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const url of ["https://checkout.dodopayments.com/x", "https://test.checkout.dodopayments.com.evil.test/x", "http://test.checkout.dodopayments.com/x"]) {
      dodo.intercept = ({ path }) => (path === "/checkouts" ? { session_id: "cks_x", checkout_url: url } : undefined);
      await openCheckout(shop, { kind: "pro" }, 503);
    }
  });
});

describe("webhook", () => {
  it("rejects a forged signature and ignores another account", async () => {
    const { payment } = await buyPro();
    await deliverDodo("payment.succeeded", payment, { secret: "whsec_Zm9yZ2VkLWZvcmdlZC1mb3JnZWQtZm9yZ2Vk", status: 403 });
    await deliverDodo("payment.succeeded", payment, { account: "bus_someone_else" });
    await deliverDodo("payment.failed", payment);
    expect(await ordersOf(shop)).toEqual([]);
  });

  it("grants Pro once from the API record, whatever the order of events", async () => {
    const { session, payment, subscription } = await buyPro();
    await deliverDodo("subscription.active", subscription ?? {});
    await deliverDodo("payment.succeeded", payment, { messageId: "msg_same" });
    await deliverDodo("payment.succeeded", payment, { messageId: "msg_same" });
    await deliverDodo("subscription.updated", subscription ?? {});
    const order = await onlyOrder(shop);
    expect(order).toMatchObject({
      provider: "dodo",
      kind: "pro",
      fulfillment: "granted",
      netCents: 999,
      taxCents: 80,
      totalCents: 1079,
      credits: 2_800_000,
      feeCents: null,
      // Phí dự kiến lấy theo Dodo (6% + 40 cent trên tổng có thuế), không theo Polar.
      estimatedFeeCents: 105,
      issues: [],
    });
    expect(await lotsOf(shop)).toMatchObject([{ source: "pro", amount: 2_800_000, sourceKey: `dodo:sandbox:${ACCOUNT}:order:${payment["payment_id"]}` }]);
    expect(await checkoutOf(shop, session.id)).toMatchObject({ status: "paid" });
    expect(await subscriptionsOf()).toMatchObject([{ provider: "dodo", status: "active", endedAt: null }]);
    await openCheckout(shop, { kind: "pro" }, 409);
  });

  it("does not trust amounts inside the event", async () => {
    const { payment } = await buyTopUp(7);
    await deliverDodo("payment.succeeded", { ...payment, total_amount: 999_999, product_cart: [{ product_id: "x", quantity: 9000 }] });
    expect(await onlyOrder(shop)).toMatchObject({ kind: "topup", units: 7, netCents: 700, credits: 1_400_000, fulfillment: "granted" });
  });

  it("sends foreign currency, a wrong price and a stranger's payment to staff instead of granting", async () => {
    const { payment } = await buyTopUp(5);
    dodo.change(dodo.payments, String(payment["payment_id"]), { currency: "INR", total_amount: 42_000 });
    await deliverDodo("payment.succeeded", payment);
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "review", credits: 0 });

    const stray = dodo.payment({ total_amount: 999, tax: 0, customer: { customer_id: "cus_x" }, metadata: {}, product_cart: [], checkout_session_id: null });
    await deliverDodo("payment.succeeded", stray);
    expect(await ordersOf(shop)).toHaveLength(1);
    expect(JSON.stringify(await issues())).not.toContain(String(stray["payment_id"]));
  });

  it("keeps the event and tries again when Dodo cannot answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { payment } = await buyPro();
    dodo.intercept = ({ path }) => (path.startsWith("/payments/") ? new Response("{}", { status: 403 }) : undefined);
    await deliverDodo("payment.succeeded", payment);
    expect(await ordersOf(shop)).toEqual([]);
    const [event] = await admin<BillingEvent[]>("GET", `/apps/${shop.slug}/billing/events?status=pending`);
    expect(event).toMatchObject({ provider: "dodo", error: "Dodo Payments HTTP 403", attempts: 1 });
    dodo.intercept = () => undefined;
    await admin("POST", `/apps/${shop.slug}/billing/events/${event?.id}/retry`, { reason: "Chạy lại" });
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "granted" });
  });
});

describe("subscription", () => {
  /** Dodo không ghi rõ lần gia hạn có mang metadata của phiên mua hay không, nên thử cả trường hợp không có gì. */
  it("grants a renewal that carries none of our references", async () => {
    const { payment, subscription } = await buyPro();
    await deliverDodo("payment.succeeded", payment);
    const key = String(subscription?.["subscription_id"]);
    const next = dodo.change(dodo.subscriptions, key, { metadata: {}, previous_billing_date: days(30), next_billing_date: days(60) });
    const renewal = dodo.payment({
      created_at: days(0.001),
      total_amount: 1079,
      tax: 80,
      customer: payment["customer"],
      metadata: {},
      charge_type: "renewal",
      subscription_id: key,
      checkout_session_id: null,
      product_cart: null,
      service_periods: [{ subscription_id: key, starts_at: days(30), ends_at: days(60), proration_factor: "1" }],
    });
    await deliverDodo("subscription.renewed", next);
    await deliverDodo("payment.succeeded", renewal);
    const orders = await ordersOf(shop);
    expect(orders.map(({ billingReason, fulfillment }) => [billingReason, fulfillment])).toEqual([
      ["subscription_cycle", "granted"],
      ["subscription_create", "granted"],
    ]);
    expect(await lotsOf(shop)).toHaveLength(2);
  });

  it("keeps the paid period after a scheduled cancel and ends it at once when cancelled immediately", async () => {
    const { payment, subscription } = await buyPro();
    await deliverDodo("payment.succeeded", payment);
    const key = String(subscription?.["subscription_id"]);
    await deliverDodo("subscription.updated", dodo.change(dodo.subscriptions, key, { cancel_at_next_billing_date: true, cancelled_at: days(0) }));
    expect(await subscriptionsOf()).toMatchObject([{ status: "active", cancelAtPeriodEnd: true, endedAt: null }]);

    const stopped = days(0);
    const cancelled = dodo.change(dodo.subscriptions, key, { status: "cancelled", cancel_at_next_billing_date: false, cancelled_at: stopped });
    await deliverDodo("subscription.cancelled", cancelled);
    expect(await subscriptionsOf()).toMatchObject([{ status: "canceled", endedAt: stopped }]);
    const [lot] = await lotsOf(shop);
    expect(lot?.revokedAt?.toISOString()).toBe(stopped);
    // Đã ngừng hẳn thì mua lại được.
    await openCheckout(shop, { kind: "pro" });
  });

  it("ignores a subscription the customer never paid for and a card change", async () => {
    const { payment, subscription } = await buyPro();
    const key = String(subscription?.["subscription_id"]);
    await deliverDodo("subscription.updated", dodo.change(dodo.subscriptions, key, { status: "pending" }));
    await deliverDodo("payment.succeeded", dodo.change(dodo.payments, String(payment["payment_id"]), { is_update_payment_method: true, total_amount: 0, tax: 0 }));
    expect(await subscriptionsOf()).toEqual([]);
    expect(await ordersOf(shop)).toEqual([]);
  });
});

describe("refunds and disputes", () => {
  it("takes back the same share of credits for a partial refund, then the rest", async () => {
    const { payment } = await buyTopUp(10);
    await deliverDodo("payment.succeeded", payment);
    // Trả 540 trên 1080 đã gồm thuế: đúng một nửa tiền hàng.
    await deliverDodo("refund.succeeded", dodo.refund(payment, 540));
    expect(await onlyOrder(shop)).toMatchObject({ refundedCents: 500, reversedCredits: 1_000_000, adjustments: [{ amountCents: 500, taxCents: 40, feeCents: 100 }] });
    dodo.change(dodo.payments, String(payment["payment_id"]), { refund_status: "full" });
    await deliverDodo("refund.succeeded", dodo.refund(payment, 540));
    expect(await onlyOrder(shop)).toMatchObject({ refundedCents: 1000, reversedCredits: 2_000_000, unrecoveredCredits: 0 });
  });

  it("locks the lot the moment a refund arrives, before Dodo answers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { payment } = await buyTopUp(10);
    await deliverDodo("payment.succeeded", payment);
    const refund = dodo.refund(payment, null);
    dodo.intercept = ({ path }) => (path.startsWith("/refunds/") ? new Response("{}", { status: 403 }) : undefined);
    await deliverDodo("refund.succeeded", refund);
    expect(await lotsOf(shop)).toMatchObject([{ frozen: true, reversed: 0 }]);
    dodo.intercept = () => undefined;
    await deliverDodo("refund.succeeded", refund);
    expect(await lotsOf(shop)).toMatchObject([{ reversed: 2_000_000 }]);
  });

  it("freezes credits while a dispute is open, returns them when won and takes them when lost", async () => {
    const { payment } = await buyTopUp(10);
    await deliverDodo("payment.succeeded", payment);
    const opened = dodo.dispute(payment, "dispute_opened");
    await deliverDodo("dispute.opened", opened);
    expect(await lotsOf(shop)).toMatchObject([{ frozen: true, reversed: 0 }]);
    expect((await issues()).map(({ message }) => message).join()).toContain("trang Disputes của Dodo Payments");
    await deliverDodo("dispute.won", dodo.dispute(payment, "dispute_won", String(opened["dispute_id"])));
    expect(await lotsOf(shop)).toMatchObject([{ frozen: false, reversed: 0 }]);
    // Quá hạn trả lời cũng là thua.
    await deliverDodo("dispute.expired", dodo.dispute(payment, "dispute_expired", String(opened["dispute_id"])));
    expect(await lotsOf(shop)).toMatchObject([{ frozen: false, reversed: 2_000_000 }]);
    expect((await onlyOrder(shop)).adjustments).toMatchObject([{ kind: "dispute", status: "lost", amountCents: 1000, feeCents: 3000 }]);
  });

  it("does not grant an order that was fully refunded before its first event", async () => {
    const { payment } = await buyTopUp(10);
    await deliverDodo("refund.succeeded", dodo.refund(payment, null));
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "not_granted", credits: 0 });
  });
});

describe("reconcile", () => {
  it("recovers missed events once and stores no customer details", async () => {
    const { payment } = await buyPro();
    expect(await reconcile()).toMatchObject({ done: true });
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "granted", feeCents: null });
    const stored = await env.DB.prepare("SELECT body FROM billing_events WHERE provider='dodo' AND source='reconcile'").all<{ body: string }>();
    expect(stored.results.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored.results)).not.toContain("private@example.com");

    const before = stored.results.length;
    const again = await reconcile();
    expect(again).toMatchObject({ changed: 0 });
    // Phí thật về sau vài ngày thì mới là thay đổi.
    dodo.change(dodo.payments, String(payment["payment_id"]), { settlement_fee: 83 });
    expect((await reconcile()).changed).toBe(1);
    expect(await onlyOrder(shop)).toMatchObject({ feeCents: 83, fees: [{ feeCents: 83 }] });
    const after = await env.DB.prepare("SELECT count(*) AS n FROM billing_events WHERE provider='dodo' AND source='reconcile'").first<{ n: number }>();
    expect(after?.n).toBe(before + 1);
  });

  it("finds a refund and a cancellation that sent no webhook", async () => {
    const { payment, subscription } = await buyPro();
    await deliverDodo("payment.succeeded", payment);
    dodo.refund(payment, null);
    dodo.change(dodo.subscriptions, String(subscription?.["subscription_id"]), { status: "cancelled", cancelled_at: days(0) });
    await reconcile();
    expect(await onlyOrder(shop)).toMatchObject({ refundedCents: 999, reversedCredits: 2_800_000 });
    expect(await subscriptionsOf()).toMatchObject([{ status: "canceled" }]);
  });
});

it("only opens Dodo pages of the right mode", () => {
  for (const host of ["test.checkout.dodopayments.com", "test.customer.dodopayments.com"]) {
    expect(assertDodoUrl(`https://${host}/session/x`, "sandbox")).toBe(`https://${host}/session/x`);
    expect(() => assertDodoUrl(`https://${host}/session/x`, "production")).toThrow();
  }
  for (const url of ["https://customer.dodopayments.com/x", "https://test.dodopayments.com.evil.test/x", "http://test.customer.dodopayments.com/x"])
    expect(() => assertDodoUrl(url, "sandbox")).toThrow();
});

it("opens the Dodo portal only for the buyer and reports sales with the Dodo fee", async () => {
  await api(shop, "POST", "/portal?providers=polar,dodo", undefined, 404);
  const { payment } = await buyPro();
  await deliverDodo("payment.succeeded", payment);
  const { customer_id } = payment["customer"] as { customer_id: string };
  expect(await api<PortalSession>(shop, "POST", "/portal?providers=polar,dodo")).toEqual({
    provider: "dodo",
    url: `https://test.customer.dodopayments.com/session/${customer_id}`,
  });
  await api(shop, "POST", "/portal", undefined, 503);

  const report = await admin<SalesReport>("GET", `/apps/${shop.slug}/billing/sales-report?from=${days(-1)}&to=${days(1)}`);
  expect(report.rows.find(({ kind }) => kind === "pro")).toMatchObject({ currency: "usd" });
  expect(report.checkouts.length).toBeGreaterThan(0);
  expect(await admin<BillingOverview>("GET", `/apps/${shop.slug}/billing/overview`)).toMatchObject({
    provider: "dodo",
    organizationId: ACCOUNT,
    selling: true,
    published: { links: [{ provider: "dodo" }] },
  });
  expect(await ordersOf(shop, "&provider=polar")).toEqual([]);
  expect(await ordersOf(shop, "&provider=dodo")).toHaveLength(1);
});
