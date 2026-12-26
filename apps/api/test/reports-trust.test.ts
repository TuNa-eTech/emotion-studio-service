import { FinancialReport } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import { reconcile } from "../src/services/billing/reconcile.ts";
import { buy, db, deliver, mockPolar, newBuyer, openWorkerShop, replay, type Shop } from "./billing-helpers.ts";
import { ORGANIZATION, proOrder, subscription } from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function report(shop: Shop, byOwner = false) {
  return FinancialReport.parse(
    await admin("POST", `/apps/${shop.slug}/reports/query`, {
      from: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10),
      to: new Date().toISOString().slice(0, 10),
      ...(byOwner ? { userId: shop.user.id } : {}),
    }),
  );
}

it("không ghi nhận đơn của người lạ trước đơn đầu đúng chủ", async () => {
  const shop = await openWorkerShop();
  const step = replay(shop, await buy(shop, "pro"));
  const good = step(proOrder[1]);
  const stranger = await newBuyer();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await deliver(
    step(proOrder[1], {
      modified_at: new Date(Date.parse(good.data.modified_at!) + 1000).toISOString(),
      customer_id: crypto.randomUUID(),
      customer: { external_id: stranger.user.id, organization_id: ORGANIZATION },
      subscription: null,
    }),
  );
  await deliver(good);
  const held = await report(shop);
  expect(held.kpis.conversion).toMatchObject({ numerator: 0, denominator: 1 });
  expect(held.adoption.firstPro).toBe(0);
  expect(held.cash).toMatchObject({ net: 9990000, unattributed: 9990000, count: 1 });
  expect(held.orders[0]).toMatchObject({ userId: null, linked: false });
  expect((await report(shop, true)).cash.count).toBe(0);
  const { csv } = await admin<{ csv: string }>("POST", `/apps/${shop.slug}/reports/export`, {
    from: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10),
    to: new Date().toISOString().slice(0, 10),
  });
  expect(csv).toContain(good.data.id);
  expect(csv).not.toContain(shop.user.id);
  await deliver(step(proOrder[1], { id: crypto.randomUUID() }));
  const owner = await report(shop, true);
  expect(owner.adoption.firstPro).toBe(1);
  expect(owner.kpis.conversion.numerator).toBe(1);
  expect(owner.kpis.missingPeriod).toBe(0);
  expect(owner.cash).toMatchObject({ net: 9990000, unattributed: 0, count: 1 });
  expect((await report(shop)).cash).toMatchObject({ net: 19980000, unattributed: 9990000 });
});

it("lần hỏi lỗi, sai thuê bao hoặc sai phiên bản chỉ đổi lịch thử lại", async () => {
  const shop = await openWorkerShop();
  const step = replay(shop, await buy(shop, "pro"));
  const end = Date.now() - 3600000;
  const start = new Date(end - 86400000).toISOString();
  const stop = new Date(end).toISOString();
  const state = step(subscription[1], { current_period_start: start, current_period_end: stop });
  await deliver(state);
  await deliver(
    step(proOrder[1], {
      items: [{ amount: 999, proration: false, start_timestamp: start, end_timestamp: stop }],
      subscription: null,
    }),
  );
  await env.DB.prepare("update billing_subscriptions set updatedAt=? where appId=?")
    .bind(end - 1, shop.appId)
    .run();
  const check = async (response: unknown) => {
    const path = "/v1/subscriptions/" + state.data.id;
    const polar = mockPolar({ ["GET " + path]: () => response });
    try {
      await reconcile(env, db, shop.appId);
      expect(polar.calls.some((c) => c.path === path)).toBe(true);
    } finally {
      polar.restore();
    }
    const row = await env.DB.prepare("select checkedAt from billing_subscriptions where appId=?").bind(shop.appId).first();
    expect(row?.checkedAt).toBeGreaterThan(end);
    const result = (await report(shop)).kpis;
    await env.DB.prepare("update billing_subscriptions set checkedAt=0 where appId=?").bind(shop.appId).run();
    return result;
  };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect((await report(shop)).kpis.pending).toBe(1);
  const newer = new Date(Date.parse(state.data.modified_at!) + 1000).toISOString();
  for (const bad of [
    new Response("{}", { status: 404 }),
    { ...state.data, id: crypto.randomUUID() },
    { ...state.data, customer_id: crypto.randomUUID() },
    { ...state.data, cancel_at_period_end: false },
    { ...state.data, checkout_id: crypto.randomUUID() },
    { ...state.data, modified_at: newer, customer_id: crypto.randomUUID() },
    { ...state.data, modified_at: "2000-01-01T00:00:00Z" },
  ]) {
    expect(await check(bad)).toMatchObject({ pending: 1, canceled: 0, renewal: { denominator: 0 } });
  }
  expect(await check(state.data)).toMatchObject({ pending: 0, canceled: 1, renewal: { denominator: 1 } });
  expect(
    await check({
      ...state.data,
      modified_at: new Date(Date.parse(newer) + 1000).toISOString(),
      status: "past_due",
      cancel_at_period_end: false,
    }),
  ).toMatchObject({ pending: 0, canceled: 0, paymentIssues: 1, renewal: { denominator: 1 } });
});
