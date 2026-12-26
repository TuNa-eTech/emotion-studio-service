import type { ReconcileResult } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { processDue } from "../src/services/billing/inbox.ts";
import { reconcile, sweepBilling } from "../src/services/billing/reconcile.ts";
import {
  buy,
  db,
  deliver,
  givePro,
  lotsOf,
  mockPolar,
  newBuyer,
  onlyOrder,
  openShop,
  type PolarCall,
  replay,
  type Shop,
} from "./billing-helpers.ts";
import { dispute, disputedOrder, firstRefund, proOrder, type Recorded, subscription, topUpOrder } from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

let shared: Shop;
beforeAll(async () => {
  shared = await openShop();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.prepare("DELETE FROM billing_sync").run();
});

async function topUp() {
  const shop: Shop = { ...shared, ...(await newBuyer()) };
  await givePro(shop);
  return { shop, event: replay(shop, await buy(shop, "topup")) };
}
const page = (items: unknown[], maxPage = 1) => ({ items, pagination: { total_count: items.length, max_page: maxPage } });

/** Polar đang giữ đúng những mục này. */
function polarHolding(store: Partial<Record<"orders" | "subscriptions" | "refunds" | "disputes", Recorded[]>>) {
  const handlers: Record<string, (call: PolarCall) => unknown> = {};
  for (const [resource, items] of Object.entries(store)) {
    handlers[`GET /v1/${resource}`] = () => page(items.map(({ data }) => data));
    for (const { data } of items) handlers[`GET /v1/${resource}/${data.id}`] = () => data;
  }
  return mockPolar(handlers);
}

describe("reconcile", () => {
  it("recovers purchases whose webhooks were all lost, exactly once", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[2]);
    const polar = polarHolding({ orders: [paid] });
    const run = () => admin<ReconcileResult>("POST", `/apps/${shop.slug}/billing/reconcile`, { reason: "Webhook bị rớt" });
    expect(await run()).toEqual({ scanned: 1, changed: 1, processed: 1, done: true });
    expect(await run()).toMatchObject({ changed: 0 });
    // Webhook đến muộn sau khi đối soát đã cấp.
    await deliver(event(topUpOrder[1]));
    await deliver(paid);
    expect(await lotsOf(shop)).toHaveLength(1);
    expect(await onlyOrder(shop)).toMatchObject({ feeCents: 75, fulfillment: "granted" });
    for (const { method, query } of polar.calls.filter(({ path }) => path === "/v1/orders")) {
      expect([method, query.get("organization_id")]).toEqual(["GET", env.POLAR_ORGANIZATION_ID]);
    }
  });

  it("recovers a lost subscription change, refund and dispute", async () => {
    const buyerShop: Shop = { ...shared, ...(await newBuyer()) };
    const pro = replay(buyerShop, await buy(buyerShop, "pro"));
    await deliver(pro(proOrder[1]));
    const { shop, event } = await topUp();
    await deliver(event(topUpOrder[1]));
    const second = await topUp();
    await deliver(second.event(disputedOrder[1]));

    const endedAt = "2026-12-28T00:00:00.000000Z";
    polarHolding({
      subscriptions: [pro(subscription[3], { status: "canceled", ended_at: endedAt, modified_at: endedAt })],
      refunds: [event(firstRefund[0])],
      disputes: [second.event(dispute[1])],
    });
    await reconcile(env, db);
    expect((await lotsOf(buyerShop))[0]?.endsAt).toEqual(new Date(endedAt));
    expect(await lotsOf(shop)).toMatchObject([{ remaining: 600_000 }]);
    expect(await lotsOf(second.shop)).toMatchObject([{ remaining: 0 }]);
  });

  it("fetches the order when its refund arrives first", async () => {
    const { shop, event } = await topUp();
    polarHolding({ orders: [event(topUpOrder[2])] });
    await deliver(event(firstRefund[0]));
    expect(await onlyOrder(shop)).toMatchObject({ fulfillment: "granted", reversedCredits: 400_000 });
  });

  it("picks up a fee that arrives after the order left the recent list", async () => {
    const { shop, event } = await topUp();
    await deliver(event(topUpOrder[1]));
    expect((await onlyOrder(shop)).feeCents).toBeNull();
    const late = event(topUpOrder[2]);
    mockPolar({ [`GET /v1/orders/${late.data.id}`]: () => late.data });
    await sweepBilling(env, db);
    expect(await onlyOrder(shop)).toMatchObject({ feeCents: 75, reversedCredits: 0 });
  });

  it("continues a long scan on the next run and remembers how far it got", async () => {
    const { event } = await topUp();
    const seen: string[] = [];
    mockPolar({
      "GET /v1/orders": ({ query }) => {
        seen.push(query.get("page") ?? "");
        return page([event(topUpOrder[2]).data], 5);
      },
    });
    expect((await reconcile(env, db)).done).toBe(false);
    expect((await reconcile(env, db)).done).toBe(true);
    // Đọc lại trang 3 vì đơn mới có thể đã đẩy danh sách đi một nấc.
    expect(seen).toEqual(["1", "2", "3", "3", "4", "5"]);
    seen.length = 0;
    await env.DB.prepare("UPDATE billing_sync SET syncedUntil = ?").bind(Date.now() + 30 * 86_400_000).run();
    await reconcile(env, db);
    expect(seen).toEqual(["1"]);
  });

  it("does not run twice at the same time", async () => {
    const polar = mockPolar();
    await Promise.all([reconcile(env, db), reconcile(env, db)]);
    expect(polar.calls.filter(({ path }) => path === "/v1/refunds")).toHaveLength(1);
  });

  it("still processes received events when Polar is down", async () => {
    const { shop, event } = await topUp();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await deliver(event(topUpOrder[1]));
    await env.DB.prepare("UPDATE billing_sync SET lockedUntil = NULL").run();
    mockPolar({ "GET /v1/orders": () => new Response("{}", { status: 500 }) });
    await expect(sweepBilling(env, db)).resolves.toBeUndefined();
    expect(await processDue(env, db)).toBe(0);
    expect(await lotsOf(shop)).toHaveLength(1);
  });

  it("does nothing where payments are switched off", async () => {
    const polar = mockPolar();
    await sweepBilling({ ...env, POLAR_ENABLED: "0" } as unknown as Env, db);
    expect(polar.calls).toHaveLength(0);
  });
});
