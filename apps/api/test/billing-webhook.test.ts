import type { BillingEvent, BillingIssue, BillingSubscription } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { billingIssues } from "../src/db/schema/index.ts";
import { creditsToReverse, returnedCents } from "../src/services/billing/apply.ts";
import { processDue } from "../src/services/billing/inbox.ts";
import { bindLedger } from "../src/services/billing/ledger.ts";
import { sweepBilling } from "../src/services/billing/reconcile.ts";
import {
  api,
  buy,
  checkoutOf,
  db,
  deliver,
  envelope,
  givePro,
  ledger,
  lotsOf,
  mockPolar,
  newBuyer,
  onlyOrder,
  openShop,
  ordersOf,
  post,
  publish,
  replay,
  type Shop,
  sign,
  spendLot,
  connectTestLedger,
} from "./billing-helpers.ts";
import {
  dispute,
  disputedOrder,
  firstRefund,
  proOrder,
  renewalOrder,
  secondRefund,
  subscription,
  topUpOrder,
} from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

let shared: Shop;
beforeAll(async () => {
  shared = await openShop();
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function buyer(): Promise<Shop> {
  const shop = { ...shared, ...(await newBuyer()) };
  await givePro(shop);
  return shop;
}
/** Chỉ mua Pro khi chưa có quyền; license thử không ảnh hưởng tới thuê bao. */
async function topUp(units = 5) {
  const shop = await buyer();
  const purchase = await buy(shop, "topup", units);
  return { shop, purchase, event: replay(shop, purchase) };
}
async function pro() {
  const shop = { ...shared, ...(await newBuyer()) };
  const purchase = await buy(shop, "pro");
  return { shop, purchase, event: replay(shop, purchase) };
}
const count = async (table: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const makeDue = () => env.DB.prepare("UPDATE billing_events SET nextAttemptAt = 0, lockedUntil = NULL WHERE status = 'pending'").run();
const issuesOf = async (shop: Shop, orderId: string, status = "open") =>
  (await admin<BillingIssue[]>("GET", `/apps/${shop.slug}/billing/issues?status=${status}`)).filter((issue) => issue.orderId === orderId);
const subscriptionOf = async (shop: Shop) =>
  (await admin<BillingSubscription[]>("GET", `/apps/${shop.slug}/billing/subscriptions`)).find(({ user }) => user?.id === shop.user.id);
const silence = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

describe("signature", () => {
  it("accepts only an exact, recent signature and stores nothing otherwise", async () => {
    const { event } = await topUp();
    const body = envelope(event(topUpOrder[1]));
    const good = await sign(body);
    const before = await count("billing_events");
    const bad: [string, Record<string, string>][] = [
      [body, {}],
      [body.replace('"units":5', '"units":500'), good],
      [`${body} `, good],
      [body, { ...good, "webhook-id": "msg_other" }],
      [body, await sign(body, { secret: "whsec_d3Jvbmc=" })],
      [body, await sign(body, { at: Date.now() - 6 * 60_000 })],
      [body, await sign(body, { at: Date.now() + 6 * 60_000 })],
    ];
    for (const [content, headers] of bad) expect((await post(content, headers)).status).toBe(403);
    expect(await count("billing_events")).toBe(before);
  });

  it("limits the body size and ignores unrelated events", async () => {
    const before = await count("billing_events");
    expect((await post("x".repeat(1024 * 1024 + 1), {})).status).toBe(400);
    for (const type of ["customer.updated", "something.new"]) {
      await deliver({ type, data: { id: "x", created_at: "", modified_at: null } });
    }
    expect(await count("billing_events")).toBe(before);
  });
});

describe("top-up", () => {
  it("replays the recorded purchase and refunds: grant once, late fee, exact reversal", async () => {
    const { shop, purchase, event } = await topUp();
    await deliver(event(topUpOrder[0]));
    await deliver(event(topUpOrder[1]));
    expect(await checkoutOf(shop, purchase.id)).toMatchObject({ status: "paid", credits: 1_000_000 });
    let order = await onlyOrder(shop);
    // 5% của 500 cộng 50 cent là phí thật; ước tính dùng 6,5% nên cao hơn.
    expect(order).toMatchObject({ feeCents: null, estimatedFeeCents: 83, netCents: 500, offerVersion: 1, fulfillment: "granted" });

    await deliver(event(topUpOrder[2]));
    await deliver(event(firstRefund[0]));
    order = await onlyOrder(shop);
    expect(order).toMatchObject({ feeCents: 75, reversedCredits: 400_000, lot: { remaining: 600_000 } });
    await deliver(event(topUpOrder[3]));
    await deliver(event(firstRefund[1]));
    expect((await onlyOrder(shop)).reversedCredits).toBe(400_000);

    await deliver(event(topUpOrder[4]));
    await deliver(event(secondRefund[0]));
    order = await onlyOrder(shop);
    expect(order).toMatchObject({ status: "refunded", refundedCents: 500, reversedCredits: 1_000_000, lot: { remaining: 0 }, issues: [] });
    expect(order.adjustments).toHaveLength(2);
    expect(order.fees).toHaveLength(1);
  });

  it("gives the same result for any order of delivery and for repeats", async () => {
    const { shop, event } = await topUp();
    const all = [...topUpOrder, ...firstRefund, ...secondRefund].map((step) => event(step));
    silence();
    for (const step of all.toReversed()) {
      await deliver(step);
      await deliver(step);
    }
    await makeDue();
    await processDue(env, db, 100);
    // Đã hoàn hết trước khi cấp, nên không cấp gì.
    expect(await onlyOrder(shop)).toMatchObject({ status: "refunded", refundedCents: 500, fulfillment: "not_granted", feeCents: 75 });
    expect(await lotsOf(shop)).toHaveLength(0);
  });

  it("grants once under concurrent deliveries with the same and different event ids", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    const id = `msg_${crypto.randomUUID()}`;
    silence();
    await Promise.all([deliver(paid, id), deliver(paid, id), deliver(paid), deliver(event(topUpOrder[2])), deliver(paid)]);
    await makeDue();
    await processDue(env, db, 100);
    expect(await lotsOf(shop)).toMatchObject([{ amount: 1_000_000, valueCents: 500, kind: "topup" }]);
    expect(await ordersOf(shop)).toMatchObject([{ fulfillment: "granted", feeCents: 75 }]);
  });

  it("does not grant for an unpaid order", async () => {
    const { shop, event } = await topUp();
    await deliver(event(topUpOrder[0], { paid: false, status: "pending" }));
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "waiting", paidAt: null });
    expect(await lotsOf(shop)).toHaveLength(0);
  });

  it("holds every order that does not match its checkout for review", async () => {
    silence();
    const customer = topUpOrder[0]?.data["customer"] as object;
    const cases: Record<string, unknown>[] = [
      { customer: { ...customer, external_id: "someone-else" } },
      { product_id: crypto.randomUUID() },
      { currency: "eur" },
      { units: 6 },
      { units: 4, subtotal_amount: 400, net_amount: 400 },
      { subtotal_amount: 100, net_amount: 100 },
      { net_amount: 400 },
      { discount_amount: 500, net_amount: 0 },
      { billing_reason: "subscription_cycle" },
    ];
    for (const change of cases) {
      const { shop, purchase, event } = await topUp();
      const step = event(topUpOrder[1]);
      const forged = "customer" in change ? change : { ...change };
      await deliver({ ...step, data: { ...step.data, ...forged } });
      const order = await onlyOrder(shop);
      expect(order, JSON.stringify(change)).toMatchObject({ fulfillment: "review", credits: 0, issues: [{ kind: "order_mismatch" }] });
      expect(await checkoutOf(shop, purchase.id)).toMatchObject({ status: "review", credits: null });
      expect(await lotsOf(shop)).toHaveLength(0);
    }
  });

  it("does not record an order of another organization", async () => {
    const { shop, event } = await topUp();
    const step = event(topUpOrder[1]);
    await deliver({ ...step, data: { ...step.data, customer: { external_id: shop.user.id, organization_id: crypto.randomUUID() } } });
    expect(await ordersOf(shop)).toHaveLength(0);
    expect(await lotsOf(shop)).toHaveLength(0);
  });

  it("quarantines paid orders that came from no known checkout", async () => {
    const { shop, event } = await topUp();
    const step = event(topUpOrder[1]);
    await deliver({ ...step, data: { ...step.data, checkout_id: crypto.randomUUID(), metadata: {} } });
    const orders = await admin<{ items: { polarOrderId: string; fulfillment: string }[] }>("GET", `/apps/${shop.slug}/billing/orders`);
    expect(orders.items.find(({ polarOrderId }) => polarOrderId === step.data.id)).toBeUndefined();
    const stored = await env.DB.prepare("SELECT id, fulfillment, appId, userId FROM billing_orders WHERE polarOrderId = ?")
      .bind(step.data.id)
      .first<{ id: string }>();
    expect(stored).toMatchObject({ fulfillment: "review", appId: null, userId: null });
    await admin("GET", `/apps/${shop.slug}/billing/orders/${stored?.id}`, undefined, 404);
    expect(await lotsOf(shop)).toHaveLength(0);
  });

  it("finds the checkout by its own reference when saving the Polar id was lost", async () => {
    const { shop, purchase, event } = await topUp();
    await env.DB.prepare("UPDATE billing_checkouts SET polarCheckoutId = NULL, url = NULL, status = 'creating' WHERE id = ?")
      .bind(purchase.id)
      .run();
    await deliver(event(topUpOrder[1]));
    expect(await lotsOf(shop)).toHaveLength(1);
  });
});

describe("crash and failure", () => {
  it("keeps a paid order pending without a wallet, then grants after it is connected", async () => {
    const { shop, event } = await topUp();
    bindLedger(null);
    try {
      await deliver(event(topUpOrder[1]));
      for (let round = 0; round < 15; round += 1) {
        await makeDue();
        await processDue(env, db, 100);
      }
      expect(await ordersOf(shop)).toMatchObject([{ fulfillment: "waiting" }]);
    } finally {
      await connectTestLedger();
    }
    await makeDue();
    await processDue(env, db, 100);
    expect(await lotsOf(shop)).toHaveLength(1);
  });

  it("rolls everything back when the wallet write fails, and finishes on retry", async () => {
    const { shop, event } = await topUp();
    const log = silence();
    // Bản ghi ví hỏng ở câu lệnh cuối của batch.
    bindLedger({
      ...ledger,
      grant: (db, input) => [...ledger.grant(db, input), ...ledger.grant(db, { ...input, amount: -1, orderKey: "bad" })],
    });
    try {
      await deliver(event(topUpOrder[1]));
      expect(await ordersOf(shop)).toMatchObject([{ fulfillment: "waiting", credits: 0 }]);
      expect(await lotsOf(shop)).toHaveLength(0);
      expect(JSON.stringify(log.mock.calls)).not.toContain(shop.user.email);
    } finally {
      await connectTestLedger();
    }
    await makeDue();
    await processDue(env, db, 100);
    expect(await lotsOf(shop)).toHaveLength(1);
  });

  it("resumes an event whose worker died while holding it", async () => {
    const { shop, event } = await topUp();
    const step = event(topUpOrder[1]);
    bindLedger(null);
    await deliver(step);
    await connectTestLedger();
    await env.DB.prepare("UPDATE billing_events SET nextAttemptAt = 0, lockedUntil = ? WHERE polarId = ?")
      .bind(Date.now() + 60_000, step.data.id)
      .run();
    await processDue(env, db, 100);
    expect(await lotsOf(shop)).toHaveLength(0);
    await env.DB.prepare("UPDATE billing_events SET lockedUntil = 1 WHERE polarId = ?").bind(step.data.id).run();
    await processDue(env, db, 100);
    expect(await lotsOf(shop)).toHaveLength(1);
  });

  it("parks unreadable events with an issue and lets staff retry them", async () => {
    const { shop, event } = await topUp();
    silence();
    const step = event(topUpOrder[1]);
    await deliver({ ...step, data: { ...step.data, net_amount: "500" } });
    const events = await admin<BillingEvent[]>("GET", `/apps/${shop.slug}/billing/events?status=failed`);
    const failed = events.find(({ polarId }) => polarId === step.data.id);
    expect(failed?.error).toContain("net_amount");
    expect(failed).not.toHaveProperty("body");
    const retried = await admin<BillingEvent>("POST", `/apps/${shop.slug}/billing/events/${failed?.id}/retry`, { reason: "Thử lại" });
    expect(retried.status).toBe("failed");
  });
});

describe("Pro", () => {
  it("replays the recorded subscription: early status, grant, cancel, resume, next period", async () => {
    const { shop, purchase, event } = await pro();
    // Polar gửi trạng thái "active" trước khi đơn được thu; chưa cấp gì.
    await deliver(event(subscription[0]));
    expect(await lotsOf(shop)).toHaveLength(0);
    for (const step of proOrder) await deliver(event(step));
    const [first] = await lotsOf(shop);
    expect(first).toMatchObject({
      kind: "pro",
      amount: 2_800_000,
      valueCents: 999,
      startsAt: new Date("2026-12-26T08:04:51.590Z"),
      endsAt: new Date("2027-01-26T08:04:51.590Z"),
    });
    expect(await checkoutOf(shop, purchase.id)).toMatchObject({ status: "paid", credits: 2_800_000 });

    await deliver(event(subscription[1]));
    expect(await subscriptionOf(shop)).toMatchObject({ status: "active", cancelAtPeriodEnd: true, endedAt: null });
    expect((await lotsOf(shop))[0]?.endsAt).toEqual(first?.endsAt);
    await deliver(event(subscription[2]));
    await deliver(event(subscription[1]));
    expect((await subscriptionOf(shop))?.cancelAtPeriodEnd).toBe(false);

    // Sang kỳ chưa phải là đã trả tiền kỳ đó.
    await deliver(event(subscription[3]));
    expect(await lotsOf(shop)).toHaveLength(1);
  });

  it("grants $9.99 Pro and $5 top-up as exactly 3,800,000 credits", async () => {
    const { shop, event } = await pro();
    await deliver(event(proOrder[1]));
    await givePro(shop);
    await deliver(replay(shop, await buy(shop, "topup", 5))(topUpOrder[1]));
    expect((await lotsOf(shop)).reduce((sum, lot) => sum + lot.amount, 0)).toBe(3_800_000);
  });

  it("grants each paid period once, at the price and credits agreed at signup", async () => {
    const own = await openShop();
    const purchase = await buy(own, "pro");
    const event = replay(own, purchase);
    const first = event(proOrder[1]);
    await deliver(first);
    // Giá mới: 1.299 cent và ít credit hơn. Thuê bao cũ giữ nguyên thỏa thuận.
    const changed = mockPolar({
      [`GET /v1/products/${own.offer.values.proProductId}`]: () => ({
        id: own.offer.values.proProductId,
        organization_id: env.POLAR_ORGANIZATION_ID,
        is_archived: false,
        trial_interval: null,
        recurring_interval: "month",
        recurring_interval_count: 1,
        prices: [{ is_archived: false, price_currency: "usd", tax_behavior: "exclusive", amount_type: "fixed", price_amount: 1299 }],
      }),
    });
    await publish(own.slug, { proPriceCents: 1299, proCredits: 1_000_000 });
    changed.restore();

    const next = event(renewalOrder[0]);
    await deliver(next);
    await deliver(next);
    silence();
    // Một đơn khác đòi cấp lại đúng kỳ đó.
    await deliver({ ...next, data: { ...next.data, id: crypto.randomUUID() } });
    const lots = await lotsOf(own);
    expect(lots.map(({ amount }) => amount)).toEqual([2_800_000, 2_800_000]);
    const orders = await ordersOf(own);
    expect(orders.map(({ fulfillment }) => fulfillment).toSorted()).toEqual(["granted", "granted", "review"]);
    const duplicate = orders.find(({ fulfillment }) => fulfillment === "review");
    expect(await issuesOf(own, duplicate?.id ?? "")).toMatchObject([{ kind: "duplicate_period" }]);
  });

  it("does not grant a plan change or an order without a clear period", async () => {
    silence();
    for (const change of [{ billing_reason: "subscription_update" }, { items: [] }]) {
      const { shop, event } = await pro();
      await deliver(event(proOrder[1], change));
      expect(await lotsOf(shop)).toHaveLength(0);
      expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "review" });
    }
  });

  it("ends access at the moment Polar ended the subscription, whichever event arrives first", async () => {
    for (const revokeFirst of [false, true]) {
      const { shop, event } = await pro();
      const steps = [event(proOrder[1]), event(subscription[4])];
      for (const step of revokeFirst ? steps.toReversed() : steps) await deliver(step);
      // Sự kiện cũ đến sau không được mở lại quyền.
      await deliver(event(subscription[2]));
      expect((await lotsOf(shop))[0]?.endsAt).toEqual(new Date("2026-12-26T08:23:34.635Z"));
      expect(await subscriptionOf(shop)).toMatchObject({ status: "canceled" });
    }
  });

  it("blocks a second subscription while one is past due, and allows a new one after it ended", async () => {
    const { shop, event } = await pro();
    await deliver(event(proOrder[1]));
    await deliver(event(subscription[3], { status: "past_due" }));
    await api(shop, "POST", "/checkouts", { requestKey: crypto.randomUUID(), kind: "pro" }, 409);
    // Thu thất bại: đơn của kỳ mới chưa trả thì không cấp gì.
    await deliver(event(renewalOrder[0], { paid: false, status: "pending" }));
    expect(await lotsOf(shop)).toHaveLength(1);

    await deliver(event(subscription[4]));
    const again = await buy(shop, "pro");
    await deliver(replay(shop, again)(proOrder[1]));
    expect(await checkoutOf(shop, again.id)).toMatchObject({ status: "paid" });
    expect(await lotsOf(shop)).toHaveLength(2);
  });

  it("flags a fully refunded period whose subscription still runs", async () => {
    const { shop, event } = await pro();
    await deliver(event(proOrder[1]));
    await deliver(event(proOrder[2], { refunded_amount: 999, status: "refunded" }));
    const order = await onlyOrder(shop);
    expect(order).toMatchObject({ reversedCredits: 2_800_000, issues: [{ kind: "refunded_subscription_active" }] });
  });

  it("closes that reminder once the subscription ends, also for a renewed one", async () => {
    const { shop, event } = await pro();
    await deliver(event(proOrder[1]));
    await deliver(event(proOrder[2], { refunded_amount: 999, status: "refunded" }));
    await deliver(event(renewalOrder[0]));
    await deliver(event(subscription[4]));
    const mine = and(
      eq(billingIssues.polarId, event(proOrder[1]).data.id),
      eq(billingIssues.kind, "refunded_subscription_active"),
    );
    expect(await db.select().from(billingIssues).where(mine)).toMatchObject([{ status: "resolved", resolvedBy: "system" }]);

    // Lời nhắc còn sót từ trước khi có bản sửa: chạy lại phải tự nhận ra thuê bao đã ngừng.
    await db.update(billingIssues).set({ status: "open", resolvedBy: null, resolvedAt: null }).where(mine);
    const [stale] = await db.select().from(billingIssues).where(mine);
    const refunded = event(proOrder[2], { refunded_amount: 999, status: "refunded" }).data;
    const polar = mockPolar({ [`GET /v1/orders/${stale!.polarId}`]: () => refunded });
    const path = `/apps/${shop.slug}/billing/issues/${stale!.id}/resolve`;
    expect(await admin("POST", path, { action: "retry", reason: "Thuê bao đã thu hồi" })).toMatchObject({ status: "resolved" });
    polar.restore();
  });
});

describe("dispute", () => {
  it("replays the recorded lost dispute, which leaves the order marked as paid", async () => {
    const { shop, event } = await topUp(7);
    await deliver(event(disputedOrder[1]));
    await deliver(event(dispute[0]));
    let order = await onlyOrder(shop);
    expect(order).toMatchObject({ reversedCredits: 0, issues: [{ kind: "dispute_open", status: "open" }] });
    expect((await lotsOf(shop))[0]?.frozen).toBe(true);

    await deliver(event(disputedOrder[2]));
    await deliver(event(dispute[1]));
    await deliver(event(dispute[0]));
    order = await onlyOrder(shop);
    expect(order).toMatchObject({ status: "paid", refundedCents: 0, reversedCredits: 1_400_000, lot: { remaining: 0 } });
    expect(order.issues).toMatchObject([{ kind: "dispute_open", status: "resolved", resolvedBy: "system" }]);

    const fee = await admin<typeof order>("PUT", `/apps/${shop.slug}/billing/adjustments/${order.adjustments[0]?.id}/fee`, {
      feeCents: 1500,
      reason: "Theo bảng kê",
    });
    expect(fee.adjustments).toMatchObject([{ kind: "dispute", status: "lost", feeCents: 1500 }]);
  });

  it("releases the lot when the dispute is won", async () => {
    const { shop, event } = await topUp(7);
    await deliver(event(disputedOrder[1]));
    await deliver(event(dispute[0]));
    await deliver(event(dispute[1], { status: "won" }));
    expect(await lotsOf(shop)).toMatchObject([{ frozen: false, remaining: 1_400_000 }]);
  });

  it("counts a refund created by the dispute only once", () => {
    const order = { netCents: 700, refundedCents: 0 };
    const lost = { kind: "dispute" as const, polarId: "d", polarDisputeId: "d", status: "lost", amountCents: 700 };
    const linked = { kind: "refund" as const, polarId: "r", polarDisputeId: "d", status: "succeeded", amountCents: 700 };
    expect(returnedCents(order, [lost, linked])).toBe(700);
    expect(returnedCents(order, [{ ...linked, polarDisputeId: null, amountCents: 200 }])).toBe(200);
    expect(returnedCents(order, [{ ...linked, status: "pending" }])).toBe(0);
    expect(returnedCents(order, [{ ...lost, status: "won" }])).toBe(0);
  });
});

describe("credits already used", () => {
  it("takes back only what is left in that lot and retries when a hold is released", async () => {
    const { shop, event } = await topUp();
    await deliver(event(topUpOrder[1]));
    const other = replay(shop, await buy(shop, "topup", 5));
    await deliver(other(topUpOrder[1]));
    const [lot] = await lotsOf(shop);
    if (!lot) throw new Error("lot missing");
    await spendLot(lot.orderKey, { spent: 300_000, held: 200_000 });
    await deliver(event(topUpOrder[4]));

    const after = await lotsOf(shop);
    expect(after.find(({ orderKey }) => orderKey === lot.orderKey)).toMatchObject({ remaining: 0, reversed: 500_000 });
    expect(after.find(({ orderKey }) => orderKey !== lot.orderKey)).toMatchObject({ remaining: 1_000_000, reversed: 0 });
    const order = (await ordersOf(shop)).find(({ refundedCents }) => refundedCents === 500);
    expect(await issuesOf(shop, order?.id ?? "")).toMatchObject([{ kind: "credits_unrecovered" }]);

    // Job hỏng, phần giữ quay về lô: lượt quét sau thu nốt.
    await spendLot(lot.orderKey, { held: -200_000 });
    mockPolar();
    await sweepBilling(env, db);
    expect((await lotsOf(shop)).find(({ orderKey }) => orderKey === lot.orderKey)).toMatchObject({ remaining: 0, reversed: 700_000 });
  });

  it("rounds a partial refund in the buyer's favour and never past the lot", () => {
    expect(creditsToReverse(1_000_000, 1, 300)).toBe(3333);
    expect(creditsToReverse(1_000_000, 300, 300)).toBe(1_000_000);
    expect(creditsToReverse(1_000_000, 0, 300)).toBe(0);
    expect(creditsToReverse(900_000_000_000_000, 33_333, 100_000)).toBe(299_997_000_000_000);
  });
});
