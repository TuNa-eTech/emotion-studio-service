import type { CheckoutSession } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client.ts";
import {
  aiJobs,
  billingAdjustments,
  billingCheckouts,
  billingEvents,
  billingIssues,
  billingOrders,
  creditEntries,
  creditLots,
} from "../src/db/schema/index.ts";
import { applyDispute, applyOrder, applyRefund, applySubscription, syncReversal } from "../src/services/billing/apply.ts";
import { processDue, processEvent, receiveWebhook } from "../src/services/billing/inbox.ts";
import { PolarDispute, PolarOrder, PolarRefund, PolarSubscription } from "../src/services/billing/providers/polar/payloads.ts";
import { orderKey } from "../src/services/billing/providers/keys.ts";
import { sweepBilling } from "../src/services/billing/reconcile.ts";
import { adjustJob, settle } from "../src/services/settlement.ts";
import { readWallet, reserve } from "../src/services/studio-access.ts";
import { api, buy, db, deliver, envelope, givePro, mockPolar, newBuyer, openWorkerShop, orderDetail, replay, sign, type Shop } from "./billing-helpers.ts";
import {
  dispute,
  disputedOrder,
  firstRefund,
  ORGANIZATION,
  proOrder,
  type Recorded,
  renewalOrder,
  secondRefund,
  subscription,
  topUpOrder,
} from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

/*
 * Các tình huống từ lần duyệt trước khi phát hành. Mọi test ở đây dùng ví thật của Worker trên D1,
 * dừng đúng câu lệnh bằng chốt chặn thay vì chờ thời gian, và chỉ giả lập HTTP tới Polar.
 */
const scope = { provider: "polar" as const, environment: "sandbox" as const, organizationId: ORGANIZATION };
const reason = "Kiểm tra phục hồi";
let shared: Shop;
beforeAll(async () => {
  shared = await openWorkerShop();
});
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM billing_sync").run();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const silence = () => vi.spyOn(console, "error").mockImplementation(() => undefined);
const portalCalls = (polar: ReturnType<typeof mockPolar>) => polar.calls.filter(({ path }) => path === "/v1/customer-sessions");
const makeDue = () => env.DB.prepare("UPDATE billing_events SET nextAttemptAt = 0, lockedUntil = NULL WHERE status = 'pending'").run();
const later = (at: string, seconds = 1) => new Date(Date.parse(at) + seconds * 1000).toISOString();

async function topUp(units = 5) {
  const shop: Shop = { ...shared, ...(await newBuyer()) };
  await givePro(shop);
  const purchase = await buy(shop, "topup", units);
  return { shop, purchase, event: replay(shop, purchase) };
}

/** Kỳ của bản ghi được dời về quanh hiện tại để ví thật coi là đang hiệu lực. */
async function pro() {
  const shop: Shop = { ...shared, ...(await newBuyer()) };
  const purchase = await buy(shop, "pro");
  const step = replay(shop, purchase);
  const start = new Date(Date.now() - 3_600_000).toISOString();
  const end = new Date(Date.now() + 30 * 86_400_000).toISOString();
  const items = [{ amount: 999, proration: false, start_timestamp: start, end_timestamp: end }];
  const period = { current_period_start: start, current_period_end: end };
  const order = (change: Record<string, unknown> = {}): Recorded => {
    const base = step(proOrder[1]);
    const embedded = { ...(base.data["subscription"] as object), ...period };
    return { ...base, data: { ...base.data, items, subscription: embedded, ...change } };
  };
  const status = (index: number, change: Record<string, unknown> = {}) => step(subscription[index], { ...period, ...change });
  return { shop, purchase, step, order, status, start, end };
}

const walletOf = (shop: Shop, now?: Date) => readWallet(db, shop.appId, shop.user.id, now);
const accessOf = async (shop: Shop, now?: Date) => (await walletOf(shop, now)).access;
const orderOf = (event: Recorded) => db.select().from(billingOrders).where(eq(billingOrders.polarOrderId, event.data.id)).get();
const lotOf = (event: Recorded) =>
  db
    .select()
    .from(creditLots)
    .where(eq(creditLots.sourceKey, orderKey(scope, event.data.id)))
    .get();
const reversalsOf = async (event: Recorded) => {
  const lot = await lotOf(event);
  return db
    .select()
    .from(creditEntries)
    .where(and(eq(creditEntries.lotId, lot?.id ?? ""), eq(creditEntries.kind, "reversal")));
};
/** Ví phải cân: sổ, số dư và các lô cùng một con số. */
async function expectBalanced(shop: Shop) {
  expect((await walletOf(shop)).verified).toBe(true);
}

/** Giữ credit bằng đúng câu lệnh của luồng tạo job. */
async function hold(shop: Shop, amount: number, on = db) {
  const wallet = await readWallet(on, shop.appId, shop.user.id);
  const id = crypto.randomUUID();
  await on.batch([
    on.insert(aiJobs).values({
      id,
      accountId: wallet.account.id,
      requestKey: crypto.randomUUID(),
      request: { capability: "speech.generate.v1", input: { text: "Chào", voice: "test" } },
      provider: "simulated",
      creditsPer1000: 0,
      heldCredits: amount,
    }),
    ...reserve(on, wallet, id, amount, "audio"),
  ]);
  const job = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
  if (!job) throw new Error("job missing");
  return job;
}
const finish = (job: Awaited<ReturnType<typeof hold>>, charged: number, on = db) =>
  settle(on, job, { from: ["queued"], status: charged ? "succeeded" : "failed", charged });

interface Sent {
  sql: string;
  params: unknown[];
}
/**
 * D1 bị can thiệp ở lần ghi khớp điều kiện. `pause`: dừng ngay trước lần đầu, cho tới khi được mở.
 * `die`: ghi xong rồi Worker chết, mọi lệnh sau đều hỏng.
 */
function intercept(matches: (sent: Sent) => boolean, { pause = false, die = false }) {
  let arrive = () => {};
  let open = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (open = resolve));
  let armed = pause;
  let dead = false;
  const alive = () => {
    if (dead) throw new Error("Worker đã dừng");
  };
  const send = async <T>(sent: Sent[], write: () => Promise<T>): Promise<T> => {
    alive();
    const hit = sent.some(matches);
    if (armed && hit) {
      armed = false;
      arrive();
      await released;
    }
    const result = await write();
    if (die && hit) dead = true;
    return result;
  };
  const real = new WeakMap<object, { statement: D1PreparedStatement; sent: Sent }>();
  const wrap = (statement: D1PreparedStatement, sent: Sent): D1PreparedStatement => {
    const run =
      (method: "run" | "all" | "raw" | "first") =>
      (...args: []) =>
        send([sent], () => (statement[method] as (...args: []) => Promise<unknown>)(...args));
    const wrapped = {
      bind: (...params: unknown[]) => wrap(statement.bind(...params), { ...sent, params }),
      run: run("run"),
      all: run("all"),
      raw: run("raw"),
      first: run("first"),
    } as unknown as D1PreparedStatement;
    real.set(wrapped, { statement, sent });
    return wrapped;
  };
  const d1 = {
    prepare: (sql: string) => wrap(env.DB.prepare(sql), { sql, params: [] }),
    batch: (statements: D1PreparedStatement[]) => {
      const parts = statements.map((statement) => real.get(statement)!);
      return send(
        parts.map(({ sent }) => sent),
        () => env.DB.batch(parts.map(({ statement }) => statement)),
      );
    },
  } as unknown as D1Database;
  return { db: createDb(d1), reached, open, isDead: () => dead };
}
const paused = (matches: (sent: Sent) => boolean) => intercept(matches, { pause: true });
const diesAfter = (matches: (sent: Sent) => boolean) => intercept(matches, { die: true });
const inserts = (table: string) => (sent: Sent) => sent.sql.toLowerCase().startsWith(`insert into "${table}"`);
const writesFulfillment = (value: string) => (sent: Sent) => /^update "billing_orders"/i.test(sent.sql) && sent.params.includes(value);

describe("1 · stale and mismatched identity", () => {
  it("ignores an older matching payment after a newer mismatched one, and never opens a portal", async () => {
    const { shop, order } = await pro();
    const stranger = await newBuyer();
    const good = order();
    const newer = order({
      modified_at: later(good.data.modified_at!),
      customer_id: crypto.randomUUID(),
      customer: { external_id: stranger.user.id, organization_id: ORGANIZATION },
      subscription: null,
    });
    silence();
    await deliver(newer);
    await deliver(good);
    await deliver(good);
    expect(await orderOf(good)).toMatchObject({ fulfillment: "review", credits: 0, polarCustomerId: newer.data["customer_id"] });
    expect(await lotOf(good)).toBeUndefined();
    expect((await accessOf(shop)).plan).toBe("free");
    const polar = mockPolar({ "POST /v1/customer-sessions": () => ({ customer_portal_url: "https://sandbox.polar.sh/portal/x" }) });
    await api(shop, "POST", "/portal", undefined, 404);
    await api({ ...shop, ...stranger }, "POST", "/portal", undefined, 404);
    expect(portalCalls(polar)).toHaveLength(0);
  });

  it("keeps a valid grant but quarantines it when a newer snapshot changes customer", async () => {
    for (const change of [
      { customer_id: crypto.randomUUID() },
      { customer: { external_id: "someone-else", organization_id: ORGANIZATION } },
      { subscription_id: crypto.randomUUID() },
    ]) {
      const { shop, order } = await pro();
      const good = order();
      await deliver(good);
      silence();
      await deliver(order({ modified_at: later(good.data.modified_at!), refunded_amount: 999, ...change }));
      expect(await orderOf(good)).toMatchObject({
        fulfillment: "granted",
        polarCustomerId: good.data["customer_id"],
        polarModifiedAt: good.data.modified_at,
        refundedCents: 0,
      });
      expect((await accessOf(shop)).availableCredits).toBe(2_800_000);
      const polar = mockPolar({ "POST /v1/customer-sessions": () => ({ customer_portal_url: "https://sandbox.polar.sh/portal/x" }) });
      await api(shop, "POST", "/portal", undefined, 404);
      expect(portalCalls(polar)).toHaveLength(0);
      polar.restore();
    }
  });

  it("does not grant an older paid snapshot after a newer unpaid one, but accepts the next paid one", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(event(topUpOrder[2], { paid: false, status: "pending" }));
    await deliver(paid);
    expect(await orderOf(paid)).toMatchObject({ fulfillment: "waiting", paid: false });
    expect(await lotOf(paid)).toBeUndefined();
    await deliver(event(topUpOrder[2], { modified_at: later(topUpOrder[2]!.data.modified_at!) }));
    expect((await accessOf(shop)).availableCredits).toBe(1_000_000);
  });

  it("aborts a grant whose order changed between validation and commit", async () => {
    const { event } = await topUp();
    const paid = event(topUpOrder[1]);
    const gate = paused(writesFulfillment("granted"));
    const first = applyOrder(gate.db, scope, PolarOrder.parse(paid.data));
    await gate.reached;
    await deliver(event(topUpOrder[2], { paid: false, status: "pending" }));
    gate.open();
    await first;
    expect(await orderOf(paid)).toMatchObject({ fulfillment: "waiting", credits: 0 });
    expect(await lotOf(paid)).toBeUndefined();
  });

  it("does not let another customer's snapshot take over a saved subscription", async () => {
    const { shop, order, status, end } = await pro();
    const good = order();
    await deliver(good);
    silence();
    const at = new Date().toISOString();
    await deliver(status(0, { customer_id: crypto.randomUUID(), modified_at: at, status: "canceled", ended_at: at }));
    expect((await lotOf(good))?.revokedAt).toBeNull();
    expect(await accessOf(shop)).toMatchObject({ plan: "pro", periodEnd: end });
  });
});

describe("2 · payment racing a refund", () => {
  const full = (event: ReturnType<typeof replay>) => event(topUpOrder[4]);

  it("leaves nothing spendable when the grant commits while the refund decides", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    const grant = paused(writesFulfillment("granted"));
    const decline = paused(writesFulfillment("not_granted"));
    const granting = applyOrder(grant.db, scope, PolarOrder.parse(paid.data));
    await grant.reached;
    const refunding = applyOrder(decline.db, scope, PolarOrder.parse(full(event).data));
    await decline.reached;
    grant.open();
    await granting;
    decline.open();
    await refunding;
    expect((await accessOf(shop)).availableCredits).toBe(0);
    for (const step of [paid, full(event), full(event)]) await deliver(step);
    expect((await accessOf(shop)).availableCredits).toBe(0);
    expect((await orderOf(paid))?.fulfillment).toBe("not_granted");
    expect(await lotOf(paid)).toBeUndefined();
    await expectBalanced(shop);
  });

  it("reverses once when the refund arrives after a committed grant", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(paid);
    await Promise.all([deliver(full(event)), deliver(full(event)), deliver(event(firstRefund[0])), deliver(event(secondRefund[0]))]);
    await makeDue();
    await processDue(env, db, 100);
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, reversed: 1_000_000 });
    expect((await reversalsOf(paid)).reduce((sum, { amount }) => sum + amount, 0)).toBe(-1_000_000);
    await expectBalanced(shop);
  });

  it("retries the grant when a refund record lands just before it commits", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    const gate = paused(writesFulfillment("granted"));
    const granting = applyOrder(gate.db, scope, PolarOrder.parse(paid.data));
    await gate.reached;
    await applyRefund(db, scope, PolarRefund.parse(event(firstRefund[0]).data));
    gate.open();
    await granting;
    expect(await lotOf(paid)).toMatchObject({ remaining: 600_000, reversed: 400_000 });
    expect((await accessOf(shop)).availableCredits).toBe(600_000);
    await expectBalanced(shop);
  });

  it("takes a known partial refund off inside the grant itself", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(event(topUpOrder[1], { paid: false, status: "pending" }));
    await deliver(event(firstRefund[0]));
    const dying = diesAfter(writesFulfillment("granted"));
    await applyOrder(dying.db, scope, PolarOrder.parse(paid.data)).catch(() => undefined);
    expect(dying.isDead()).toBe(true);
    expect(await orderOf(paid)).toMatchObject({ fulfillment: "granted", reversalTarget: 400_000, reversedCredits: 400_000 });
    expect((await accessOf(shop)).availableCredits).toBe(600_000);
    await deliver(paid);
    expect(await lotOf(paid)).toMatchObject({ remaining: 600_000, reversed: 400_000 });
    await expectBalanced(shop);
  });

  it("freezes a lot disputed before its order inside the grant itself", async () => {
    const { shop, event } = await topUp(7);
    const paid = event(disputedOrder[1]);
    await deliver(event(disputedOrder[0], { paid: false, status: "pending" }));
    await deliver(event(dispute[0]));
    const dying = diesAfter(writesFulfillment("granted"));
    await applyOrder(dying.db, scope, PolarOrder.parse(paid.data)).catch(() => undefined);
    expect(dying.isDead()).toBe(true);
    expect(await lotOf(paid)).toMatchObject({ frozen: true, remaining: 1_400_000 });
    expect((await accessOf(shop)).availableCredits).toBe(0);
  });
});

describe("3 · credits returned after a refund", () => {
  async function refundedWhileHeld(charged = 0) {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(paid);
    const job = await hold(shop, 1_000_000);
    if (charged) await finish(job, charged);
    await deliver(event(topUpOrder[4]));
    return { shop, event, paid, job };
  }
  const buyAnother = async (shop: Shop) => {
    const event = replay(shop, await buy(shop, "topup", 5))(topUpOrder[1]);
    await deliver(event);
    return event;
  };

  it("does not let a released hold be spent again, and leaves other lots usable", async () => {
    const { shop, paid, job } = await refundedWhileHeld();
    const other = await buyAnother(shop);
    expect(await finish(job, 0)).toBe(true);
    // Không chạy cron hay đồng bộ nào ở giữa.
    expect((await accessOf(shop)).availableCredits).toBe(1_000_000);
    await expect(hold(shop, 1_000_001)).rejects.toMatchObject({ code: "insufficient_credit" });
    await hold(shop, 1_000_000);
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, held: 0, reversed: 1_000_000 });
    expect(await lotOf(other)).toMatchObject({ remaining: 0, held: 1_000_000, reversed: 0 });
    expect(await orderOf(paid)).toMatchObject({ reversedCredits: 1_000_000, reversalTarget: 1_000_000 });
    const issues = await db.select().from(billingIssues).where(eq(billingIssues.orderId, (await orderOf(paid))!.id));
    expect(issues).toMatchObject([{ kind: "credits_unrecovered", status: "resolved" }]);
    expect(await finish(job, 0)).toBe(false);
    await expectBalanced(shop);
  });

  it("does not let an adjustment of spent credits be spent again", async () => {
    const { shop, paid, job } = await refundedWhileHeld(1_000_000);
    const input = { requestKey: crypto.randomUUID(), amount: 300_000, reason };
    await adjustJob(db, shop.appId, job.id, "staff@example.com", input);
    await adjustJob(db, shop.appId, job.id, "staff@example.com", input);
    expect((await accessOf(shop)).availableCredits).toBe(0);
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, spent: 700_000, reversed: 300_000 });
    expect(await orderOf(paid)).toMatchObject({ reversedCredits: 300_000 });
    await expectBalanced(shop);
  });

  it("returns only the part that is not owed after a partial refund", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(paid);
    const job = await hold(shop, 900_000);
    await deliver(event(topUpOrder[3]));
    // Hoàn 40%: lấy ngay 100.000 còn lại, còn nợ 300.000.
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, reversed: 100_000 });
    await finish(job, 200_000);
    expect(await lotOf(paid)).toMatchObject({ remaining: 400_000, spent: 200_000, reversed: 400_000 });
    expect((await accessOf(shop)).availableCredits).toBe(400_000);
    await expectBalanced(shop);
  });

  it("keeps a released hold frozen while a dispute is open, then takes it back", async () => {
    const { shop, event } = await topUp(7);
    const paid = event(disputedOrder[1]);
    await deliver(paid);
    const job = await hold(shop, 1_400_000);
    await deliver(event(dispute[0]));
    await finish(job, 0);
    expect((await accessOf(shop)).availableCredits).toBe(0);
    await deliver(event(dispute[1]));
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, reversed: 1_400_000 });
    await expectBalanced(shop);
  });

  it("closes the race between a release and the refund, whichever commits first", async () => {
    for (const settleFirst of [true, false]) {
      const { shop, event } = await topUp();
      const paid = event(topUpOrder[1]);
      await deliver(paid);
      const job = await hold(shop, 1_000_000);
      if (settleFirst) {
        // Lượt thu hồi đã đọc lô khi chưa còn gì, rồi job trả lại toàn bộ.
        const gate = paused((sent) => /^update "billing_orders"/i.test(sent.sql) && /reversalTarget/i.test(sent.sql));
        const refunding = applyOrder(gate.db, scope, PolarOrder.parse(event(topUpOrder[4]).data));
        await gate.reached;
        await finish(job, 0);
        gate.open();
        await refunding;
      } else {
        const gate = paused((sent) => /^update "ai_jobs"/i.test(sent.sql));
        const settling = finish(job, 0, gate.db);
        await gate.reached;
        await deliver(event(topUpOrder[4]));
        gate.open();
        await settling;
      }
      expect((await accessOf(shop)).availableCredits).toBe(0);
      expect(await lotOf(paid)).toMatchObject({ remaining: 0, held: 0, reversed: 1_000_000 });
      await expectBalanced(shop);
    }
  });

  it("recovers a 21st order and a dismissed one without starving behind spent orders", async () => {
    const { shop, paid, job } = await refundedWhileHeld(1_000_000);
    const stuck = (await orderOf(paid))!;
    // 22 đơn đã tiêu hết, không bao giờ thu được, đứng trước đơn cần thu.
    const blockers = Array.from({ length: 22 }, () => ({
      ...stuck,
      id: crypto.randomUUID(),
      polarOrderId: crypto.randomUUID(),
      checkoutId: null,
      updatedAt: new Date(1),
    }));
    const lot = (await lotOf(paid))!;
    for (const row of blockers) {
      await db.batch([
        db.insert(billingOrders).values(row),
        db.insert(creditLots).values({ ...lot, id: crypto.randomUUID(), sourceKey: orderKey(scope, row.polarOrderId) }),
        db.insert(billingIssues).values({
          environment: "sandbox",
          orderId: row.id,
          appId: shop.appId,
          key: `test:${row.id}`,
          kind: "credits_unrecovered",
          message: "",
          createdAt: new Date(1),
        }),
      ]);
    }
    const [issue] = await db.select().from(billingIssues).where(eq(billingIssues.orderId, stuck.id));
    await admin("POST", `/apps/${shop.slug}/billing/issues/${issue!.id}/resolve`, { action: "dismiss", reason });
    // Phần trả lại từ trước khi có bản sửa: đã nằm trong lô mà chưa ai thu hồi.
    await env.DB.batch([
      env.DB.prepare("UPDATE credit_lots SET spent = spent - 250000, remaining = 250000 WHERE id = ?").bind(lot.id),
      env.DB.prepare("UPDATE billing_orders SET updatedAt = ? WHERE id = ?").bind(Date.now(), stuck.id),
      env.DB.prepare("UPDATE credit_accounts SET balance = balance + 250000, revision = revision + 1 WHERE id = ?").bind(lot.accountId),
      env.DB.prepare("INSERT INTO credit_entries (id, accountId, key, kind, amount, note, createdAt) VALUES (?, ?, ?, 'adjustment', 250000, '', 1)").bind(
        crypto.randomUUID(),
        lot.accountId,
        `test:${job.id}`,
      ),
    ]);
    mockPolar();
    for (let run = 0; run < 3; run += 1) await sweepBilling(env, db);
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, reversed: 250_000 });
  });

  it("isolates one broken order from the rest of the sweep", async () => {
    const { shop, paid } = await refundedWhileHeld(1_000_000);
    const good = (await orderOf(paid))!;
    // Đơn không có lô: luôn lỗi.
    await db.insert(billingOrders).values({
      ...good,
      id: crypto.randomUUID(),
      polarOrderId: crypto.randomUUID(),
      checkoutId: null,
      updatedAt: new Date(1),
      reversedCredits: 0,
    });
    await env.DB.prepare("UPDATE credit_lots SET spent = spent - 100000, remaining = 100000 WHERE id = ?")
      .bind((await lotOf(paid))!.id)
      .run();
    await env.DB.prepare("UPDATE credit_accounts SET balance = balance + 100000, revision = revision + 1 WHERE appId = ? AND userId = ?")
      .bind(shop.appId, shop.user.id)
      .run();
    silence();
    mockPolar();
    for (let run = 0; run < 3; run += 1) await sweepBilling(env, db);
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, reversed: 100_000 });
  });
});

describe("4 · revoked before the paid order", () => {
  const revokedAt = () => new Date(Date.now() - 60_000).toISOString();

  it("does not restore Pro when the late order carries no subscription", async () => {
    const { shop, order, status } = await pro();
    const at = revokedAt();
    await deliver({ ...status(4, { ended_at: at, modified_at: at }), type: "subscription.revoked" });
    const paid = order({ subscription: null });
    await deliver(paid);
    await deliver(paid);
    expect(await accessOf(shop)).toMatchObject({ plan: "free", availableCredits: 0 });
    expect(await lotOf(paid)).toMatchObject({ revokedAt: new Date(at) });
    expect((await lotOf(paid))!.amount).toBe(2_800_000);
    await expectBalanced(shop);
  });

  it("caps the lot inside the grant transaction, with or without embedded data", async () => {
    for (const embedded of [true, false]) {
      const { shop, order, status } = await pro();
      const at = revokedAt();
      const gate = paused(writesFulfillment("granted"));
      const paid = order(embedded ? {} : { subscription: null });
      if (!embedded) await deliver(status(0));
      const granting = applyOrder(gate.db, scope, PolarOrder.parse(paid.data));
      await gate.reached;
      // Ngừng thuê bao sau khi đơn đã được kiểm tra nhưng trước khi ghi.
      await applySubscription(db, scope, PolarSubscription.parse(status(4, { ended_at: at, modified_at: at }).data));
      gate.open();
      await granting;
      expect((await lotOf(paid))?.revokedAt).toEqual(new Date(at));
      expect((await accessOf(shop)).plan).toBe("free");
    }
  });

  it("waits for the subscription instead of guessing, then asks Polar for it", async () => {
    const { shop, order, status } = await pro();
    const at = revokedAt();
    const paid = order({ subscription: null });
    silence();
    await deliver(paid);
    expect(await orderOf(paid)).toMatchObject({ fulfillment: "waiting" });
    expect((await accessOf(shop)).plan).toBe("free");
    const saved = status(4, { ended_at: at, modified_at: at });
    mockPolar({ [`GET /v1/subscriptions/${saved.data.id}`]: () => saved.data });
    await makeDue();
    await processDue(env, db, 100);
    expect(await orderOf(paid)).toMatchObject({ fulfillment: "granted" });
    expect(await accessOf(shop)).toMatchObject({ plan: "free", availableCredits: 0 });
  });

  it("rejects an embedded subscription that is not the one on the order", async () => {
    silence();
    for (const change of [{ id: crypto.randomUUID() }, { customer_id: crypto.randomUUID() }]) {
      const { shop, order } = await pro();
      const embedded = order().data["subscription"] as object;
      const paid = order({ subscription: { ...embedded, ...change } });
      await deliver(paid);
      expect(await orderOf(paid)).toMatchObject({ fulfillment: "review", credits: 0 });
      expect((await accessOf(shop)).plan).toBe("free");
    }
  });

  it("keeps the whole paid period for an ordinary cancel at period end", async () => {
    const { shop, order, status, end } = await pro();
    const at = new Date().toISOString();
    await deliver(status(1, { modified_at: at }));
    const paid = order({ subscription: null });
    await deliver(paid);
    expect(await accessOf(shop)).toMatchObject({ plan: "pro", availableCredits: 2_800_000, periodEnd: end });
    expect((await lotOf(paid))?.revokedAt).toBeNull();
    // Polar ngừng thuê bao đúng cuối kỳ.
    await deliver(status(4, { ended_at: end, modified_at: later(at) }));
    expect((await accessOf(shop)).periodEnd).toBe(end);
  });

  it("flags a renewal paid for a period after the subscription ended", async () => {
    const { shop, order, status, end } = await pro();
    await deliver(order());
    const at = revokedAt();
    await deliver(status(4, { ended_at: at, modified_at: at }));
    const next = order({
      id: crypto.randomUUID(),
      billing_reason: renewalOrder[0]!.data["billing_reason"],
      checkout_id: null,
      subscription: null,
      items: [{ amount: 999, proration: false, start_timestamp: end, end_timestamp: later(end, 86_400 * 30) }],
    });
    await deliver(next);
    expect((await accessOf(shop, new Date(Date.parse(end) + 1000))).plan).toBe("free");
    const issues = await db.select().from(billingIssues).where(eq(billingIssues.orderId, (await orderOf(next))!.id));
    expect(issues.map(({ kind }) => kind)).toContain("paid_after_end");
  });
});

describe("5 · refunds that finish late", () => {
  // Ba lượt cron trên D1 giả lập, mỗi lượt đối soát đến 50 lần hoàn. Giữ nguyên quy mô khi chạy song song.
  it("follows every pending refund to its end, however many newer ones exist", { timeout: 30_000 }, async () => {
    // 60 lần hoàn đang chờ khác, cũ hơn, để thử xoay vòng.
    const refunds: (typeof billingAdjustments.$inferInsert)[] = [];
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(paid);
    const pending = event(firstRefund[0], { status: "pending", created_at: "2026-10-01T00:00:00.000000Z" });
    await deliver(pending);
    expect(await lotOf(paid)).toMatchObject({ remaining: 1_000_000 });
    const saved = (await db.select().from(billingAdjustments).where(eq(billingAdjustments.polarId, pending.data.id)).get())!;
    for (let index = 0; index < 60; index += 1) {
      refunds.push({ ...saved, id: crypto.randomUUID(), polarId: crypto.randomUUID(), updatedAt: new Date(1) });
    }
    for (let start = 0; start < refunds.length; start += 6) await db.insert(billingAdjustments).values(refunds.slice(start, start + 6));

    const done = { ...pending.data, status: "succeeded", modified_at: "2026-12-26T09:00:00.000000Z" };
    const recent = Array.from({ length: 100 }, () => ({
      ...pending.data,
      id: crypto.randomUUID(),
      organization_id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
    }));
    mockPolar({
      "GET /v1/refunds": ({ query }) => {
        const ids = query.getAll("id");
        if (!ids.length) return { items: recent, pagination: { total_count: 700, max_page: 7 } };
        const items = ids.flatMap((id) => (id === done.id ? [done] : refunds.some(({ polarId }) => polarId === id) ? [{ ...pending.data, id }] : []));
        return { items, pagination: { total_count: items.length, max_page: 1 } };
      },
    });
    await env.DB.prepare(
      "INSERT INTO billing_sync (environment, scope, resource, syncedUntil, page) VALUES ('sandbox', '', 'refunds', ?, 1)",
    )
      .bind(Date.now() + 30 * 86_400_000)
      .run();
    for (let run = 0; run < 3; run += 1) await sweepBilling(env, db);
    expect(await lotOf(paid)).toMatchObject({ remaining: 600_000, reversed: 400_000 });
    expect((await accessOf(shop)).availableCredits).toBe(600_000);
    expect(await reversalsOf(paid)).toHaveLength(1);
    await db.delete(billingAdjustments).where(
      inArray(
        billingAdjustments.polarId,
        refunds.map(({ polarId }) => polarId),
      ),
    );
  });
});

describe("6 · checkouts that lost their last event", () => {
  const checkoutRow = (id: string) => db.select().from(billingCheckouts).where(eq(billingCheckouts.id, id)).get();
  const snapshot = (purchase: { id: string; polarId: string }, status: string) => ({
    type: "checkout.updated",
    data: {
      id: purchase.polarId,
      created_at: new Date(Date.now() - 1000).toISOString(),
      modified_at: new Date(Date.now() + 1000).toISOString(),
      status,
      organization_id: ORGANIZATION,
      metadata: { checkout_ref: purchase.id },
      client_secret: "do-not-store-this",
      customer_email: "private@example.com",
    },
  });
  const tryAgain = (shop: Shop, status = 200) =>
    api<CheckoutSession>(shop, "POST", "/checkouts", { requestKey: crypto.randomUUID(), kind: "pro" }, status);

  it("releases a processing checkout only after Polar says it failed", async () => {
    const { shop, purchase } = await pro();
    await deliver(snapshot(purchase, "confirmed"));
    silence();
    const unreachable = mockPolar({ [`GET /v1/checkouts/${purchase.polarId}`]: () => new Response("{}", { status: 500 }) });
    await tryAgain(shop, 409);
    unreachable.restore();
    const unsure = mockPolar({ [`GET /v1/checkouts/${purchase.polarId}`]: () => snapshot(purchase, "succeeded").data });
    await tryAgain(shop, 409);
    unsure.restore();
    const failed = { ...snapshot(purchase, "failed").data, modified_at: new Date(Date.now() + 2000).toISOString() };
    const polar = mockPolar({ [`GET /v1/checkouts/${purchase.polarId}`]: () => failed });
    expect((await tryAgain(shop)).id).not.toBe(purchase.id);
    expect(await checkoutRow(purchase.id)).toMatchObject({ status: "failed" });
    expect(polar.calls.filter(({ method, path }) => method === "POST" && path === "/v1/checkouts")).toHaveLength(1);
  });

  it("recovers stuck checkouts from cron without storing their secrets", async () => {
    const { shop, purchase } = await pro();
    await deliver(snapshot(purchase, "confirmed"));
    await env.DB.prepare("UPDATE billing_checkouts SET updatedAt = 1 WHERE id = ?").bind(purchase.id).run();
    const expired = { ...snapshot(purchase, "expired").data, modified_at: new Date(Date.now() + 2000).toISOString() };
    const polar = mockPolar({ [`GET /v1/checkouts/${purchase.polarId}`]: () => expired });
    await sweepBilling(env, db);
    polar.restore();
    expect(await checkoutRow(purchase.id)).toMatchObject({ status: "expired" });
    const bodies = await db.select({ body: billingEvents.body, source: billingEvents.source }).from(billingEvents);
    expect(bodies.filter(({ source, body }) => source === "reconcile" && body.includes("do-not-store-this"))).toEqual([]);
    mockPolar();
    await tryAgain(shop);
  });

  it("asks Polar before replacing a checkout that only looks expired here", async () => {
    const { shop, purchase } = await pro();
    await env.DB.prepare("UPDATE billing_checkouts SET expiresAt = 1 WHERE id = ?").bind(purchase.id).run();
    const polar = mockPolar({ [`GET /v1/checkouts/${purchase.polarId}`]: () => snapshot(purchase, "confirmed").data });
    await tryAgain(shop, 409);
    expect(polar.calls.filter(({ method }) => method === "POST")).toHaveLength(0);
    expect(await checkoutRow(purchase.id)).toMatchObject({ status: "processing" });
  });

  it("closes a checkout whose payment was fully refunded before it was granted", async () => {
    const { shop, purchase, order, status } = await pro();
    await deliver(snapshot(purchase, "succeeded"));
    const refunded = order({ status: "refunded", refunded_amount: 999 });
    await deliver(refunded);
    expect(await orderOf(refunded)).toMatchObject({ fulfillment: "not_granted" });
    expect(await checkoutRow(purchase.id)).toMatchObject({ status: "closed" });
    // Thuê bao vẫn chạy thì chưa được mua cái thứ hai.
    await tryAgain(shop, 409);
    const at = new Date().toISOString();
    await deliver(status(4, { ended_at: at, modified_at: at }));
    mockPolar();
    await tryAgain(shop);
  });

  it("does not reopen a closed checkout from a late event", async () => {
    const { purchase, order } = await pro();
    await deliver(order());
    await deliver(snapshot(purchase, "confirmed"));
    await deliver(snapshot(purchase, "failed"));
    expect(await checkoutRow(purchase.id)).toMatchObject({ status: "closed" });
  });
});

it("repeating the reversal of a settled order changes nothing", async () => {
  const { shop, event } = await topUp();
  const paid = event(topUpOrder[1]);
  await deliver(paid);
  await deliver(event(topUpOrder[4]));
  const before = (await walletOf(shop)).account.revision;
  await syncReversal(db, scope, (await orderOf(paid))!.id);
  await syncReversal(db, scope, (await orderOf(paid))!.id);
  expect((await walletOf(shop)).account.revision).toBe(before);
});

describe("Worker dies right after recording a refund or dispute", () => {
  /** Hai lô nạp của một người: `paid` sắp bị hoàn hoặc tranh chấp, `other` phải luôn dùng được. */
  async function twoLots(units = 5, [, step = topUpOrder[1]] = topUpOrder) {
    const { shop, event } = await topUp(units);
    const other = replay(shop, await buy(shop, "topup", 5))(topUpOrder[1]);
    const paid = event(step);
    await deliver(paid);
    await deliver(other);
    return { shop, event, paid, other };
  }
  const OTHER = 1_000_000;
  /** Áp một mục rồi chết ngay sau lần ghi đầu tiên vào bảng đó. */
  async function dieAfterRecording(table: string, work: (on: typeof db) => Promise<void>, pause = false) {
    const worker = intercept(inserts(table), { die: true, pause });
    const done = work(worker.db).catch(() => undefined);
    return { ...worker, done };
  }
  const refundOf = (event: Recorded) => (on: typeof db) => applyRefund(on, scope, PolarRefund.parse(event.data));
  const disputeOf = (event: Recorded) => (on: typeof db) => applyDispute(on, scope, PolarDispute.parse(event.data));
  const orderAs = (event: Recorded) => (on: typeof db) => applyOrder(on, scope, PolarOrder.parse(event.data));

  /** Chỉ đúng `amount` được nhận ở cửa giữ credit: thừa một là bị từ chối, vừa đủ thì được. */
  async function expectAdmits(shop: Shop, amount: number) {
    expect((await accessOf(shop)).availableCredits).toBe(amount);
    await expect(hold(shop, amount + 1)).rejects.toMatchObject({ code: "insufficient_credit" });
    const job = await hold(shop, amount);
    expect(await finish(job, 0)).toBe(true);
    expect((await accessOf(shop)).availableCredits).toBe(amount);
    await expectBalanced(shop);
  }

  it("refuses refunded credits before any replay, then reverses only once", async () => {
    const { shop, event, paid, other } = await twoLots();
    const refund = event(firstRefund[0]);
    const worker = await dieAfterRecording("billing_adjustments", refundOf(refund));
    await worker.done;
    expect(worker.isDead()).toBe(true);
    await expectAdmits(shop, OTHER + 600_000);
    for (let run = 0; run < 2; run += 1) await deliver(refund);
    await syncReversal(db, scope, (await orderOf(paid))!.id);
    expect(await reversalsOf(paid)).toHaveLength(1);
    expect(await lotOf(paid)).toMatchObject({ remaining: 600_000, reversed: 400_000 });
    expect(await lotOf(other)).toMatchObject({ remaining: OTHER, reversed: 0 });
    await expectAdmits(shop, OTHER + 600_000);
  });

  it("refuses credits refunded by an order.refunded snapshot alone", async () => {
    const { shop, event, paid } = await twoLots();
    const refunded = event(topUpOrder[4]);
    const worker = await dieAfterRecording("billing_orders", orderAs(refunded));
    await worker.done;
    expect(worker.isDead()).toBe(true);
    expect(await orderOf(paid)).toMatchObject({ refundedCents: refunded.data["refunded_amount"], reversedCredits: 1_000_000 });
    await expectAdmits(shop, OTHER);
    await deliver(refunded);
    await deliver(event(firstRefund[0]));
    await deliver(event(secondRefund[0]));
    expect(await reversalsOf(paid)).toHaveLength(1);
    await expectAdmits(shop, OTHER);
  });

  it("freezes a disputed lot at once, and gives it back after a win", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    const opened = event(dispute[0]);
    const worker = await dieAfterRecording("billing_adjustments", disputeOf(opened));
    await worker.done;
    expect(worker.isDead()).toBe(true);
    expect(await lotOf(paid)).toMatchObject({ frozen: true, remaining: 1_400_000 });
    await expectAdmits(shop, OTHER);
    const issues = () => db.select().from(billingIssues).where(eq(billingIssues.polarId, opened.data.id));
    // Lời nhắc cho nhân sự cũng không được mất theo Worker.
    expect(await issues()).toMatchObject([{ kind: "dispute_open", status: "open" }]);
    await deliver(opened);
    await expectAdmits(shop, OTHER);
    await deliver(event(dispute[0], { status: "won", modified_at: later(dispute[1]!.data.modified_at!) }));
    await expectAdmits(shop, OTHER + 1_400_000);
    expect(await issues()).toMatchObject([{ status: "resolved" }]);
  });

  it("still takes back a hold released after the Worker died", async () => {
    const { shop, event, paid } = await topUp().then(async (made) => {
      const first = made.event(topUpOrder[1]);
      await deliver(first);
      return { ...made, paid: first };
    });
    const job = await hold(shop, 1_000_000);
    const worker = await dieAfterRecording("billing_orders", orderAs(event(topUpOrder[4])));
    await worker.done;
    await finish(job, 0);
    expect((await accessOf(shop)).availableCredits).toBe(0);
    await expect(hold(shop, 1)).rejects.toMatchObject({ code: "insufficient_credit" });
    await deliver(event(topUpOrder[4]));
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, held: 0, reversed: 1_000_000 });
    await expectBalanced(shop);
  });

  it("covers an order granted while its refund was being recorded", async () => {
    for (const source of ["refund", "order"] as const) {
      const { shop, event } = await topUp();
      const paid = event(topUpOrder[1]);
      await deliver(event(topUpOrder[1], { paid: false, status: "pending" }));
      const refund = event(firstRefund[0]);
      const partly = event(topUpOrder[3]);
      const worker =
        source === "refund"
          ? await dieAfterRecording("billing_adjustments", refundOf(refund), true)
          : await dieAfterRecording("billing_orders", orderAs(partly), true);
      await worker.reached;
      await deliver(paid);
      expect((await orderOf(paid))?.fulfillment).toBe("granted");
      worker.open();
      await worker.done;
      await expectAdmits(shop, 600_000);
      await deliver(refund);
      await deliver(partly);
      expect(await reversalsOf(paid)).toHaveLength(1);
      await expectAdmits(shop, 600_000);
    }
  });

  it("does not let a slow win of one dispute unfreeze a newer dispute", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    await deliver(event(dispute[0]));
    const won = event(dispute[0], { status: "won", modified_at: later(dispute[1]!.data.modified_at!) });
    const slow = paused((sent) => /^update "credit_lots"/i.test(sent.sql) && /frozen/i.test(sent.sql));
    const winning = disputeOf(won)(slow.db);
    await slow.reached;
    const second = event(dispute[0], { id: crypto.randomUUID() });
    await deliver(second);
    slow.open();
    await winning;
    expect(await lotOf(paid)).toMatchObject({ frozen: true });
    expect(await orderOf(paid)).toMatchObject({ lotFrozen: true });
    await expectAdmits(shop, OTHER);
    const open = await db
      .select()
      .from(billingIssues)
      .where(and(eq(billingIssues.orderId, (await orderOf(paid))!.id), eq(billingIssues.status, "open")));
    expect(open).toMatchObject([{ kind: "dispute_open", polarId: second.data.id }]);
    await deliver({ ...second, data: { ...second.data, status: "won", modified_at: won.data.modified_at } });
    await expectAdmits(shop, OTHER + 1_400_000);
  });

  it("does not let a slow freeze or an older snapshot undo a newer result", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    const slow = paused((sent) => /^update "credit_lots"/i.test(sent.sql) && /frozen/i.test(sent.sql));
    const freezing = disputeOf(event(dispute[0]))(slow.db);
    await slow.reached;
    await deliver(event(dispute[1]));
    slow.open();
    await freezing;
    await deliver(event(dispute[0]));
    expect(await lotOf(paid)).toMatchObject({ frozen: false, remaining: 0, reversed: 1_400_000 });
    expect(await reversalsOf(paid)).toHaveLength(1);
    await expectAdmits(shop, OTHER);
    const open = await db
      .select()
      .from(billingIssues)
      .where(and(eq(billingIssues.orderId, (await orderOf(paid))!.id), eq(billingIssues.status, "open")));
    expect(open.map(({ kind }) => kind)).not.toContain("dispute_open");
  });

  it("ignores an older win that arrives after the dispute reopened", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    const at = dispute[1]!.data.modified_at!;
    const reopened = event(dispute[0], { status: "under_review", modified_at: later(at, 5) });
    await deliver(reopened);
    await deliver(event(dispute[0], { status: "won", modified_at: at }));
    expect(await lotOf(paid)).toMatchObject({ frozen: true });
    await expectAdmits(shop, OTHER);
    const [issue] = await db.select().from(billingIssues).where(eq(billingIssues.polarId, reopened.data.id));
    expect(issue).toMatchObject({ kind: "dispute_open", status: "open" });
  });

  it("aborts an admission that read the wallet before the refund", async () => {
    const { shop, event, paid } = await twoLots();
    const slow = paused(inserts("ai_jobs"));
    const admitting = hold(shop, OTHER + 1_000_000, slow.db);
    await slow.reached;
    const worker = await dieAfterRecording("billing_orders", orderAs(event(topUpOrder[4])));
    await worker.done;
    slow.open();
    await expect(admitting).rejects.toThrow();
    expect(await lotOf(paid)).toMatchObject({ remaining: 0, held: 0 });
    await expectAdmits(shop, OTHER);
  });
});

describe("staff alert for refunded credits still owed", () => {
  const alertsOf = async (event: Recorded, status?: "open") =>
    (
      await db
        .select()
        .from(billingIssues)
        .where(
          and(
            eq(billingIssues.orderId, (await orderOf(event))!.id),
            eq(billingIssues.kind, "credits_unrecovered"),
            status && eq(billingIssues.status, status),
          ),
        )
    ).map(({ id, status, resolvedBy, message }) => ({ id, status, resolvedBy, message }));
  /** Đúng một lời nhắc đang mở, và số trong đó khớp với lô lẫn trang chi tiết đơn. */
  async function expectAlert(shop: Shop, event: Recorded, spent: number, held: number) {
    const [alert, ...others] = await alertsOf(event, "open");
    expect(others).toEqual([]);
    expect(alert?.message).toContain(`còn ${spent + held} credit`);
    expect(alert?.message).toContain(`đã dùng (${spent})`);
    expect(alert?.message).toContain(`đang giữ (${held})`);
    expect(await lotOf(event)).toMatchObject({ spent, held });
    expect((await orderDetail(shop, (await orderOf(event))!)).unrecoveredCredits).toBe(spent + held);
    return alert!;
  }
  async function sweep() {
    const polar = mockPolar();
    await sweepBilling(env, db);
    polar.restore();
  }
  async function bought() {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(paid);
    return { shop, event, paid };
  }
  const adjust = (shop: Shop, jobId: string, amount: number, requestKey: string = crypto.randomUUID()) =>
    adjustJob(db, shop.appId, jobId, "staff@example.com", { requestKey, amount, reason });

  it("leaves no alert when the job returns everything around the refund, in either order", async () => {
    for (const refundFirst of [false, true]) {
      const { shop, event, paid } = await bought();
      const job = await hold(shop, 1_000_000);
      const refunded = event(topUpOrder[4]);
      const gate = refundFirst
        ? paused((sent) => /^update "ai_jobs"/i.test(sent.sql))
        : paused((sent) => inserts("billing_issues")(sent) && sent.params.includes("credits_unrecovered"));
      const slow = refundFirst ? finish(job, 0, gate.db) : applyOrder(gate.db, scope, PolarOrder.parse(refunded.data));
      await gate.reached;
      if (refundFirst) await deliver(refunded);
      else await finish(job, 0);
      gate.open();
      await slow;
      for (const again of [() => deliver(refunded), sweep]) {
        expect(await alertsOf(paid, "open")).toEqual([]);
        await again();
      }
      expect(await alertsOf(paid, "open")).toEqual([]);
      expect((await reversalsOf(paid)).map(({ amount }) => amount)).toEqual([-1_000_000]);
      expect(await lotOf(paid)).toMatchObject({ remaining: 0, held: 0, spent: 0, reversed: 1_000_000 });
      await expectBalanced(shop);
    }
  });

  it("shows what is still owed after each manual return, then clears", async () => {
    const { shop, event, paid } = await bought();
    const job = await hold(shop, 1_000_000);
    await finish(job, 1_000_000);
    await deliver(event(topUpOrder[4]));
    const { id } = await expectAlert(shop, paid, 1_000_000, 0);
    const key = crypto.randomUUID();
    await adjust(shop, job.id, 300_000, key);
    await adjust(shop, job.id, 300_000, key);
    expect(await expectAlert(shop, paid, 700_000, 0)).toMatchObject({ id });
    // Bản cũ, bản trùng và lượt quét đều không được kéo con số lùi lại hay tạo lời nhắc thứ hai.
    await deliver(event(topUpOrder[3]));
    await deliver(event(topUpOrder[4]));
    await sweep();
    expect(await expectAlert(shop, paid, 700_000, 0)).toMatchObject({ id });
    await adjust(shop, job.id, 700_000);
    expect(await alertsOf(paid)).toMatchObject([{ id, status: "resolved", resolvedBy: "system" }]);
    await deliver(event(topUpOrder[4]));
    await sweep();
    expect(await alertsOf(paid, "open")).toEqual([]);
    await expectBalanced(shop);
  });

  it("updates the alert when held credits are charged instead of returned", async () => {
    const { shop, event, paid } = await bought();
    const job = await hold(shop, 1_000_000);
    await deliver(event(topUpOrder[4]));
    await expectAlert(shop, paid, 0, 1_000_000);
    await finish(job, 1_000_000);
    await expectAlert(shop, paid, 1_000_000, 0);
  });

  it("keeps one open alert when a larger refund replaces a smaller one", async () => {
    const { shop, event, paid } = await bought();
    const job = await hold(shop, 1_000_000);
    await deliver(event(topUpOrder[3]));
    const [first] = await alertsOf(paid, "open");
    expect(first?.message).toContain("còn 400000 credit");
    await deliver(event(topUpOrder[4]));
    const second = await expectAlert(shop, paid, 0, 1_000_000);
    expect(second.id).not.toBe(first?.id);
    expect(await alertsOf(paid)).toHaveLength(2);
    await finish(job, 0);
    expect(await alertsOf(paid, "open")).toEqual([]);
  });

  it("does not reopen a dismissed alert, but reports a larger refund", async () => {
    const { shop, event, paid } = await bought();
    const job = await hold(shop, 1_000_000);
    await finish(job, 1_000_000);
    await deliver(event(topUpOrder[3]));
    const [alert] = await alertsOf(paid, "open");
    await admin("POST", `/apps/${shop.slug}/billing/issues/${alert!.id}/resolve`, { action: "dismiss", reason });
    const [dismissed] = await alertsOf(paid);
    expect(dismissed).toMatchObject({ status: "resolved" });
    expect(dismissed?.resolvedBy).not.toBe("system");
    await adjust(shop, job.id, 100_000);
    await deliver(event(topUpOrder[3]));
    await sweep();
    expect(await alertsOf(paid)).toEqual([dismissed]);
    await deliver(event(topUpOrder[4]));
    await expectAlert(shop, paid, 900_000, 0);
    expect(await alertsOf(paid)).toContainEqual(dismissed);
  });

  it("reports the debt again when the refund returns to an earlier amount", async () => {
    const { shop, event, paid } = await bought();
    await finish(await hold(shop, 1_000_000), 1_000_000);
    const at = topUpOrder[4]!.data.modified_at!;
    await deliver(event(topUpOrder[3]));
    await deliver(event(topUpOrder[4]));
    await deliver(event(topUpOrder[3], { modified_at: later(at, 1) }));
    expect((await alertsOf(paid, "open")).map(({ message }) => message)).toEqual([expect.stringContaining("còn 400000 credit")]);
    await deliver(event(topUpOrder[3], { modified_at: later(at, 2), refunded_amount: 0 }));
    expect(await alertsOf(paid, "open")).toEqual([]);
  });

  it("drops the alert once the rest of the lot has expired", async () => {
    const { shop, order } = await pro();
    const paid = order();
    await deliver(paid);
    const job = await hold(shop, 2_800_000);
    await finish(job, 1_000_000);
    // Phần chưa dùng hết hạn trước khi tiền được hoàn.
    await db
      .update(creditLots)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(creditLots.sourceKey, orderKey(scope, paid.data.id)));
    await walletOf(shop);
    expect(await lotOf(paid)).toMatchObject({ expired: 1_800_000, spent: 1_000_000 });
    await deliver(order({ status: "refunded", refunded_amount: 999, modified_at: later(paid.data.modified_at!) }));
    await expectAlert(shop, paid, 1_000_000, 0);
    await adjust(shop, job.id, 1_000_000);
    expect(await lotOf(paid)).toMatchObject({ spent: 0, reversed: 1_000_000, expired: 1_800_000 });
    expect(await alertsOf(paid, "open")).toEqual([]);
    await sweep();
    expect(await alertsOf(paid, "open")).toEqual([]);
  });
});

/** Ký và lưu như route thật rồi dừng: Worker đã trả lời Polar nhưng chưa áp sự kiện. */
async function receiveOnly(event: Recorded, messageId?: string): Promise<string> {
  const body = envelope(event);
  const id = await receiveWebhook(env, db, "polar", new Headers(await sign(body, { id: messageId })), body);
  if (!id) throw new Error("event not stored");
  return id;
}
/** Chỉ đúng `amount` được nhận ở cửa giữ credit. */
async function admitsOnly(shop: Shop, amount: number) {
  expect((await accessOf(shop)).availableCredits).toBe(amount);
  if (amount) await finish(await hold(shop, amount), 0);
  await expect(hold(shop, amount + 1)).rejects.toMatchObject({ code: "insufficient_credit" });
  expect((await accessOf(shop)).availableCredits).toBe(amount);
  await expectBalanced(shop);
}
const PRO = 2_800_000;

describe("immediate revocation is one commit", () => {
  const revoked = (made: Awaited<ReturnType<typeof pro>>, change: Record<string, unknown> = {}) => {
    const at = new Date(Date.now() - 60_000).toISOString();
    return { ...made.status(4, { ended_at: at, modified_at: at, ...change }), type: "subscription.revoked" };
  };
  const applyTo = (on: typeof db, event: Recorded) => applySubscription(on, scope, PolarSubscription.parse(event.data));

  it("tracks corrected full refunds without overriding a staff dismissal or losing the reversal alert", async () => {
    const made = await pro();
    const paid = made.order();
    await deliver(paid);
    const original = made.step(firstRefund[0], { order_id: paid.data.id, amount: 999 });
    const change = (status: string, seconds: number) =>
      applyRefund(db, scope, PolarRefund.parse({ ...original.data, status, modified_at: later(made.start, seconds) }));
    const notices = () => db.select().from(billingIssues).where(eq(billingIssues.polarId, paid.data.id));
    const reminder = async () => (await notices()).find((i) => i.kind === "refunded_subscription_active");
    await change("succeeded", 1);
    expect(await reminder()).toMatchObject({ status: "open" });
    await change("failed", 2);
    expect(await reminder()).toMatchObject({ status: "resolved", resolvedBy: "system" });
    expect(await notices()).toContainEqual(expect.objectContaining({ kind: "refund_undone", status: "open" }));
    await change("succeeded", 3);
    const reopened = await reminder();
    expect(reopened).toMatchObject({ status: "open", resolvedAt: null, resolvedBy: null, resolution: null });
    await admin("POST", `/apps/${made.shop.slug}/billing/issues/${reopened!.id}/resolve`, { action: "dismiss", reason });
    const dismissed = await reminder();
    await change("failed", 4);
    await change("succeeded", 5);
    expect(await reminder()).toEqual(dismissed);
    expect(await reversalsOf(paid)).toHaveLength(1);
    await expectBalanced(made.shop);
  });

  it("does not open a stale reminder if a subscription ends while a past period is being refunded", async () => {
    const made = await pro();
    const end = later(made.start, 60);
    const paid = made.order({
      items: [{ amount: 999, proration: false, start_timestamp: made.start, end_timestamp: end }],
    });
    await deliver(paid);
    const refund = PolarOrder.parse({
      ...paid.data,
      subscription: null,
      status: "refunded",
      refunded_amount: 999,
      modified_at: later(paid.data.modified_at!),
    });
    // Kỳ đã hết nên sự kiện ngừng thuê bao không đổi phiên bản ví.
    const gate = paused((sent) => inserts("billing_issues")(sent) && sent.params.includes("refunded_subscription_active"));
    const writing = applyOrder(gate.db, scope, refund);
    await gate.reached;
    try {
      await applyTo(db, revoked(made));
    } finally {
      gate.open();
    }
    await writing;
    const issues = await db.select().from(billingIssues).where(eq(billingIssues.polarId, paid.data.id));
    expect(issues.filter((i) => i.kind === "refunded_subscription_active" && i.status === "open")).toHaveLength(0);
    expect(await orderOf(paid)).toMatchObject({ refundedCents: 999, reversalTarget: PRO });
    await expectBalanced(made.shop);
  });

  it("ends the paid period even when the Worker dies right after saving the subscription", async () => {
    const [made, control] = [await pro(), await pro()];
    const paid = made.order();
    await deliver(paid);
    await deliver(control.order());
    const event = revoked(made);
    const dying = diesAfter(inserts("billing_subscriptions"));
    await applyTo(dying.db, event).catch(() => undefined);
    expect(dying.isDead()).toBe(true);
    expect((await accessOf(made.shop)).plan).toBe("free");
    await admitsOnly(made.shop, 0);
    await admitsOnly(control.shop, PRO);
    const { revision } = (await walletOf(made.shop)).account;
    await deliver(event);
    await deliver(event);
    expect((await lotOf(paid))?.revokedAt).toEqual(new Date(String(event.data["ended_at"])));
    expect((await walletOf(made.shop)).account.revision).toBe(revision);
  });

  it("ends a period granted while the revocation was being saved", async () => {
    const made = await pro();
    await deliver(made.status(0));
    const worker = intercept(inserts("billing_subscriptions"), { pause: true, die: true });
    const revoking = applyTo(worker.db, revoked(made)).catch(() => undefined);
    await worker.reached;
    const paid = made.order({ subscription: null });
    await deliver(paid);
    expect((await accessOf(made.shop)).availableCredits).toBe(PRO);
    worker.open();
    await revoking;
    expect(worker.isDead()).toBe(true);
    expect((await lotOf(paid))?.revokedAt).not.toBeNull();
    await admitsOnly(made.shop, 0);
  });

  it("ends current and prepaid future periods, never one that already finished", async () => {
    const made = await pro();
    const first = made.order();
    await deliver(first);
    const period = (startsAt: string, endsAt: string) => ({
      id: crypto.randomUUID(),
      billing_reason: "subscription_cycle",
      checkout_id: null,
      subscription: null,
      items: [{ amount: 999, proration: false, start_timestamp: startsAt, end_timestamp: endsAt }],
    });
    const past = made.order(period(later(made.start, -86_400 * 30), made.start));
    const next = made.order(period(made.end, later(made.end, 86_400 * 30)));
    await deliver(past);
    await deliver(next);
    const event = revoked(made);
    const dying = diesAfter(inserts("billing_subscriptions"));
    await applyTo(dying.db, event).catch(() => undefined);
    expect((await lotOf(first))?.revokedAt).toEqual(new Date(String(event.data["ended_at"])));
    expect((await lotOf(next))?.revokedAt).toEqual(new Date(made.end));
    expect((await lotOf(past))?.revokedAt).toBeNull();
    await admitsOnly(made.shop, 0);
    const afterRenewal = await accessOf(made.shop, new Date(Date.parse(made.end) + 1000));
    expect(afterRenewal).toMatchObject({ plan: "free", availableCredits: 0 });
  });

  it("ignores a stale revocation and keeps cancel at period end usable", async () => {
    const made = await pro();
    await deliver(made.order());
    await deliver(made.status(1, { modified_at: new Date().toISOString() }));
    await deliver(revoked(made));
    await admitsOnly(made.shop, PRO);
    await deliver(made.status(4, { ended_at: made.end, modified_at: later(new Date().toISOString(), 5) }));
    await admitsOnly(made.shop, PRO);
  });
});

describe("verified event stored but not applied yet", () => {
  const OTHER = 1_000_000;
  async function twoLots(units = 5, [, step = topUpOrder[1]] = topUpOrder) {
    const { shop, event } = await topUp(units);
    const other = replay(shop, await buy(shop, "topup", 5))(topUpOrder[1]);
    const paid = event(step);
    await deliver(paid);
    await deliver(other);
    return { shop, event, paid, other };
  }

  it("holds only the refunded lot until the refund is applied", async () => {
    for (const source of ["refund", "order"] as const) {
      const [{ shop, event, paid, other }, control] = [await twoLots(), await twoLots()];
      const id = await receiveOnly(source === "refund" ? event(firstRefund[0]) : event(topUpOrder[3]));
      await admitsOnly(shop, OTHER);
      await admitsOnly(control.shop, OTHER * 2);
      // Chưa áp thì chưa được trừ gì: đây là tạm giữ, không phải thu hồi.
      expect(await lotOf(paid)).toMatchObject({ frozen: true, remaining: OTHER, reversed: 0 });
      expect(await lotOf(other)).toMatchObject({ frozen: false });
      expect(await processEvent(env, db, id)).toBe(true);
      expect(await processEvent(env, db, id)).toBe(false);
      expect(await lotOf(paid)).toMatchObject({ frozen: false, remaining: 600_000, reversed: 400_000 });
      expect(await reversalsOf(paid)).toHaveLength(1);
      await admitsOnly(shop, OTHER + 600_000);
    }
  });

  it("holds a disputed lot before and after the dispute is applied", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    const id = await receiveOnly(event(dispute[0]));
    await admitsOnly(shop, OTHER);
    await processEvent(env, db, id);
    expect(await lotOf(paid)).toMatchObject({ frozen: true });
    await admitsOnly(shop, OTHER);
    await deliver(event(dispute[0], { status: "won", modified_at: later(dispute[1]!.data.modified_at!) }));
    await admitsOnly(shop, OTHER + 1_400_000);
  });

  it("holds the Pro lots of a revoked subscription but not a top-up or another subscriber", async () => {
    const [made, control] = [await pro(), await pro()];
    const paid = made.order();
    await deliver(paid);
    await deliver(control.order());
    const extra = replay(made.shop, await buy(made.shop, "topup", 5))(topUpOrder[1]);
    await deliver(extra);
    const at = new Date(Date.now() - 60_000).toISOString();
    const id = await receiveOnly({ ...made.status(4, { ended_at: at, modified_at: at }), type: "subscription.revoked" });
    await admitsOnly(made.shop, OTHER);
    await admitsOnly(control.shop, PRO);
    await processEvent(env, db, id);
    expect(await lotOf(paid)).toMatchObject({ frozen: false, revokedAt: new Date(at) });
    expect(await lotOf(extra)).toMatchObject({ frozen: false, remaining: OTHER });
    expect((await accessOf(made.shop)).plan).toBe("free");
    // Mua lại quyền Pro thì lô nạp vẫn dùng được, còn lô Pro đã thu hồi thì không.
    await givePro(made.shop);
    await admitsOnly(made.shop, OTHER);
  });

  it("releases a waiting revocation when a newer subscription state proves it outdated", async () => {
    const made = await pro();
    const paid = made.order();
    await deliver(paid);
    const at = new Date(Date.now() - 60_000).toISOString();
    const id = await receiveOnly({ ...made.status(4, { ended_at: at, modified_at: at }), type: "subscription.revoked" });
    await admitsOnly(made.shop, 0);
    await deliver(made.status(0, { modified_at: later(at, 5) }));
    await admitsOnly(made.shop, PRO);
    await processEvent(env, db, id);
    expect(await lotOf(paid)).toMatchObject({ frozen: false, revokedAt: null });
    await admitsOnly(made.shop, PRO);
  });

  it("does not hold anything for events that cannot take credits back", async () => {
    const { shop, event, paid } = await twoLots();
    const newer = later(topUpOrder[4]!.data.modified_at!, 60);
    await deliver(event(topUpOrder[2], { modified_at: newer }));
    const made = await pro();
    await deliver(made.order());
    await deliver(made.status(0, { modified_at: new Date().toISOString() }));
    const at = new Date(Date.now() - 60_000).toISOString();
    const elsewhere = { customer: { external_id: shop.user.id, organization_id: crypto.randomUUID() } };
    const refunded = { modified_at: later(newer), refunded_amount: 500 };
    for (const harmless of [
      event(firstRefund[0], { status: "pending" }),
      event(firstRefund[0], { status: "failed" }),
      event(firstRefund[0], { amount: 0 }),
      event(firstRefund[0], { organization_id: crypto.randomUUID() }),
      event(firstRefund[0], { order_id: crypto.randomUUID() }),
      event(firstRefund[0], { amount: "500" }),
      event(topUpOrder[4]),
      event(topUpOrder[4], { ...refunded, customer_id: crypto.randomUUID() }),
      event(topUpOrder[4], { ...refunded, customer: { external_id: made.shop.user.id, organization_id: ORGANIZATION } }),
      event(topUpOrder[4], { ...refunded, ...elsewhere }),
      made.status(4, { ended_at: at, modified_at: at }),
      made.status(4, { ended_at: made.end, modified_at: later(new Date().toISOString(), 5) }),
      made.status(4, { ended_at: at, modified_at: later(new Date().toISOString(), 5), customer_id: crypto.randomUUID() }),
      made.status(1, { modified_at: later(new Date().toISOString(), 5) }),
    ]) {
      await receiveOnly(harmless);
    }
    const body = envelope(event(topUpOrder[4], refunded));
    const forged = await sign(body, { secret: "whsec_someone_else" });
    await expect(receiveWebhook(env, db, "polar", new Headers(forged), body)).rejects.toMatchObject({ code: "forbidden" });
    expect(await lotOf(paid)).toMatchObject({ frozen: false });
    await admitsOnly(shop, OTHER * 2);
    await admitsOnly(made.shop, PRO);
  });

  it("reads only the waiting queue, never the event history", async () => {
    const { event } = await twoLots();
    const queries: Sent[] = [];
    const spy = intercept((sent) => sent.sql.includes("json_extract") && sent.sql.startsWith("select") && queries.push(sent) > 0, {});
    await applyRefund(spy.db, scope, PolarRefund.parse(event(firstRefund[0]).data));
    expect(queries).toHaveLength(1);
    const [query] = queries;
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query!.sql}`)
      .bind(...query!.params)
      .all<{ detail: string }>();
    const reads = plan.results.map(({ detail }) => detail).filter((detail) => detail.includes("billing_events"));
    expect(reads).toEqual([expect.stringContaining("billing_events_due_idx (status=?")]);
  });

  it("does not hold again when Polar resends an applied event", async () => {
    const { shop, event } = await twoLots();
    const refund = event(firstRefund[0]);
    const message = `msg_${crypto.randomUUID()}`;
    await processEvent(env, db, await receiveOnly(refund, message));
    await receiveOnly(refund, message);
    await admitsOnly(shop, OTHER + 600_000);
    // Cùng nội dung dưới mã khác, tới sau khi bản kia đã áp xong.
    await receiveOnly(refund);
    await admitsOnly(shop, OTHER + 600_000);
  });

  it("holds a lot granted while its refund was still waiting", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    await deliver(event(topUpOrder[1], { paid: false, status: "pending" }));
    const id = await receiveOnly(event(firstRefund[0]));
    await deliver(paid);
    expect(await lotOf(paid)).toMatchObject({ frozen: true, reversed: 0 });
    await admitsOnly(shop, 0);
    await processEvent(env, db, id);
    await admitsOnly(shop, 600_000);
  });

  it("holds the lot when the refund is stored while the grant is committing", async () => {
    const { shop, event } = await topUp();
    const paid = event(topUpOrder[1]);
    const gate = paused(writesFulfillment("granted"));
    const granting = applyOrder(gate.db, scope, PolarOrder.parse(paid.data));
    await gate.reached;
    const id = await receiveOnly(event(firstRefund[0]));
    gate.open();
    await granting;
    await admitsOnly(shop, 0);
    await processEvent(env, db, id);
    await admitsOnly(shop, 600_000);
  });

  it("keeps the hold until the last waiting event is applied, in any order", async () => {
    for (const refundFirst of [true, false]) {
      const { shop, event, paid } = await twoLots(7, disputedOrder);
      const won = event(dispute[0], { status: "won", modified_at: later(dispute[1]!.data.modified_at!) });
      const refund = event(firstRefund[0], { order_id: paid.data.id, amount: 350 });
      const opened = await receiveOnly(event(dispute[0]));
      const refunded = await receiveOnly(refund);
      // Bản thắng mới hơn áp trước bản mở còn đang chờ: tranh chấp hết hiệu lực, lần hoàn thì chưa.
      const [first, second] = refundFirst ? [refunded, null] : [null, refunded];
      if (first) {
        await processEvent(env, db, first);
        expect(await lotOf(paid)).toMatchObject({ frozen: true, reversed: 700_000 });
        await admitsOnly(shop, OTHER);
      }
      await deliver(won);
      if (second) {
        expect(await lotOf(paid)).toMatchObject({ frozen: true, reversed: 0 });
        await admitsOnly(shop, OTHER);
        await processEvent(env, db, second);
      }
      await admitsOnly(shop, OTHER + 700_000);
      await processEvent(env, db, opened);
      await admitsOnly(shop, OTHER + 700_000);
      expect(await reversalsOf(paid)).toHaveLength(1);
    }
  });

  it("does not let an update in progress lift a hold that just arrived", async () => {
    const { shop, event, paid } = await twoLots(7, disputedOrder);
    await deliver(event(dispute[0]));
    const won = event(dispute[0], { status: "won", modified_at: later(dispute[1]!.data.modified_at!) });
    const slow = paused((sent) => /^update "credit_lots"/i.test(sent.sql) && /frozen/i.test(sent.sql));
    const winning = applyDispute(slow.db, scope, PolarDispute.parse(won.data));
    await slow.reached;
    const id = await receiveOnly(event(firstRefund[0], { order_id: paid.data.id, amount: 350 }));
    slow.open();
    await winning;
    await admitsOnly(shop, OTHER);
    await processEvent(env, db, id);
    await admitsOnly(shop, OTHER + 700_000);
  });

  it("survives a Worker that dies after claiming the event, until the lease expires", async () => {
    const { shop, event, paid } = await twoLots();
    const id = await receiveOnly(event(topUpOrder[4]));
    const dying = diesAfter((sent) => /^update "billing_events"/i.test(sent.sql));
    silence();
    await processEvent(env, dying.db, id).catch(() => undefined);
    expect(dying.isDead()).toBe(true);
    expect(await processEvent(env, db, id)).toBe(false);
    await admitsOnly(shop, OTHER);
    await env.DB.prepare("UPDATE billing_events SET lockedUntil = 1, nextAttemptAt = 0 WHERE id = ?").bind(id).run();
    await processDue(env, db, 100);
    expect(await lotOf(paid)).toMatchObject({ frozen: false, remaining: 0, reversed: OTHER });
    await admitsOnly(shop, OTHER);
  });

  it("aborts an admission that read the wallet before the event was stored", async () => {
    const { shop, event, paid } = await twoLots();
    const slow = paused(inserts("ai_jobs"));
    const admitting = hold(shop, OTHER * 2, slow.db);
    await slow.reached;
    const id = await receiveOnly(event(topUpOrder[4]));
    slow.open();
    await expect(admitting).rejects.toThrow();
    expect(await lotOf(paid)).toMatchObject({ held: 0, remaining: OTHER });
    await processEvent(env, db, id);
    await admitsOnly(shop, OTHER);
  });

  it("keeps credits returned by a running job behind the hold", async () => {
    const { shop, event } = await topUp();
    await deliver(event(topUpOrder[1]));
    const job = await hold(shop, OTHER);
    const id = await receiveOnly(event(topUpOrder[4]));
    await finish(job, 0);
    await admitsOnly(shop, 0);
    await processEvent(env, db, id);
    await admitsOnly(shop, 0);
  });

  it("stays held when the event keeps failing, and lets go after staff dismiss it", async () => {
    const { shop, event, paid } = await twoLots();
    const id = await receiveOnly(event(firstRefund[0]));
    await env.DB.prepare("UPDATE billing_events SET status = 'failed' WHERE id = ?").bind(id).run();
    await db.insert(billingIssues).values({
      environment: "sandbox",
      key: `event:${id}`,
      kind: "event_failed",
      message: "",
      appId: shop.appId,
      eventId: id,
    });
    const sweep = async () => {
      const polar = mockPolar();
      await db.update(billingOrders).set({ updatedAt: new Date(0) }).where(eq(billingOrders.polarOrderId, paid.data.id));
      await sweepBilling(env, db);
      polar.restore();
    };
    await sweep();
    await admitsOnly(shop, OTHER);
    const issue = await db.select().from(billingIssues).where(eq(billingIssues.eventId, id)).get();
    await admin("POST", `/apps/${shop.slug}/billing/issues/${issue!.id}/resolve`, { action: "dismiss", reason });
    await sweep();
    expect(await lotOf(paid)).toMatchObject({ frozen: false, reversed: 0 });
    await admitsOnly(shop, OTHER * 2);
  });
});
