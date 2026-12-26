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
import { applyOrder, applyRefund, applySubscription, syncReversal } from "../src/services/billing/apply.ts";
import { processDue } from "../src/services/billing/inbox.ts";
import { PolarOrder, PolarRefund, PolarSubscription } from "../src/services/billing/payloads.ts";
import { orderKey } from "../src/services/billing/polar.ts";
import { sweepBilling } from "../src/services/billing/reconcile.ts";
import { adjustJob, settle } from "../src/services/settlement.ts";
import { readWallet, reserve } from "../src/services/studio-access.ts";
import { api, buy, db, deliver, givePro, mockPolar, newBuyer, openWorkerShop, replay, type Shop } from "./billing-helpers.ts";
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
const scope = { environment: "sandbox" as const, organizationId: ORGANIZATION };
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
async function hold(shop: Shop, amount: number) {
  const wallet = await walletOf(shop);
  const id = crypto.randomUUID();
  await db.batch([
    db.insert(aiJobs).values({
      id,
      accountId: wallet.account.id,
      requestKey: crypto.randomUUID(),
      request: { capability: "speech.generate.v1", input: { text: "Chào", voice: "test" } },
      provider: "simulated",
      creditsPer1000: 0,
      heldCredits: amount,
    }),
    ...reserve(db, wallet, id, amount, "audio"),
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
/** D1 dừng ngay trước lần ghi đầu tiên khớp điều kiện, cho tới khi được mở. */
function paused(matches: (sent: Sent) => boolean) {
  let arrive = () => {};
  let open = () => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (open = resolve));
  let armed = true;
  const pass = async (sent: Sent[]) => {
    if (!armed || !sent.some(matches)) return;
    armed = false;
    arrive();
    await released;
  };
  const real = new WeakMap<object, { statement: D1PreparedStatement; sent: Sent }>();
  const wrap = (statement: D1PreparedStatement, sent: Sent): D1PreparedStatement => {
    const run = (method: "run" | "all" | "raw" | "first") => async (...args: []) => {
      await pass([sent]);
      return (statement[method] as (...args: []) => unknown)(...args);
    };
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
    batch: async (statements: D1PreparedStatement[]) => {
      const parts = statements.map((statement) => real.get(statement)!);
      await pass(parts.map(({ sent }) => sent));
      return env.DB.batch(parts.map(({ statement }) => statement));
    },
  } as unknown as D1Database;
  return { db: createDb(d1), reached, open };
}
/** Worker chết ngay sau giao dịch khớp điều kiện: giao dịch đó đã ghi, mọi lệnh sau đều hỏng. */
function diesAfter(matches: (sent: Sent) => boolean) {
  let dead = false;
  const sentBy = new WeakMap<object, Sent>();
  const alive = () => {
    if (dead) throw new Error("Worker đã dừng");
  };
  const track = (statement: D1PreparedStatement, sent: Sent): D1PreparedStatement => {
    const bind = statement.bind.bind(statement);
    statement.bind = (...params: unknown[]) => track(bind(...params), { ...sent, params });
    sentBy.set(statement, sent);
    return statement;
  };
  const d1 = {
    prepare: (sql: string) => {
      alive();
      return track(env.DB.prepare(sql), { sql, params: [] });
    },
    batch: async (statements: D1PreparedStatement[]) => {
      alive();
      const result = await env.DB.batch(statements);
      dead = statements.some((statement) => matches(sentBy.get(statement)!));
      return result;
    },
  } as unknown as D1Database;
  return createDb(d1);
}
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
    await expect(applyOrder(dying, scope, PolarOrder.parse(paid.data))).rejects.toThrow();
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
    await expect(applyOrder(dying, scope, PolarOrder.parse(paid.data))).rejects.toThrow();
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
  it("follows every pending refund to its end, however many newer ones exist", async () => {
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
