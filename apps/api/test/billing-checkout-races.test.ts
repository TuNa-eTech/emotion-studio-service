import type { CheckoutSession, CreateCheckout } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client.ts";
import { billingCheckouts, creditEntries, creditLots, licenses, studioVersions } from "../src/db/schema/index.ts";
import { AppError } from "../src/lib/errors.ts";
import { createCheckout } from "../src/services/billing/checkouts.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { defaults } from "../src/services/studio-versions.ts";
import {
  api,
  buy,
  checkoutOf,
  db,
  deliver,
  givePro,
  mockPolar,
  newBuyer,
  newCheckout,
  openWorkerShop,
  publish,
  replay,
  type Shop,
} from "./billing-helpers.ts";
import { proOrder, topUpOrder } from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const pro = (): CreateCheckout => ({ kind: "pro", requestKey: crypto.randomUUID() });
const topUp = (): CreateCheckout => ({ kind: "topup", units: 5, requestKey: crypto.randomUUID() });
const checkout = (shop: Shop, input: CreateCheckout) => api<CheckoutSession>(shop, "POST", "/checkouts", input);
const rowOf = (shop: Shop, input: CreateCheckout) =>
  db
    .select()
    .from(billingCheckouts)
    .where(
      and(
        eq(billingCheckouts.appId, shop.appId),
        eq(billingCheckouts.userId, shop.user.id),
        eq(billingCheckouts.requestKey, input.requestKey),
      ),
    )
    .get();
const sales = (shop: Shop, enabled: boolean) =>
  admin("PUT", `/apps/${shop.slug}/billing/sales`, { enabled, reason: "Đổi trạng thái bán" });
const expireLease = (input: CreateCheckout) =>
  db
    .update(billingCheckouts)
    .set({ updatedAt: new Date(Date.now() - 31_000) })
    .where(eq(billingCheckouts.requestKey, input.requestKey));
const broken = () => Response.json({}, { status: 400 });
const silence = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

type Match = (sql: string, params: unknown[]) => boolean;
const insert: Match = (sql) => /^insert into "billing_checkouts"/i.test(sql);
const update =
  (status: string): Match =>
  (sql, params) =>
    /^update "billing_checkouts"/i.test(sql) && params[0] === status;

// Chỉ chặn câu lệnh của một lượt tạo phiên. Mọi lượt khác và webhook chạy trên D1 thật, không chờ theo đồng hồ.
async function stopAt(shop: Shop, input: CreateCheckout, match: Match) {
  let arrive = () => {};
  let resume = (_loseReply = false) => {};
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<boolean>((resolve) => (resume = (loseReply = false) => resolve(loseReply)));
  let armed = true;
  const send = async <T>(hit: boolean, run: () => Promise<T>) => {
    if (!armed || !hit) return run();
    armed = false;
    arrive();
    const loseReply = await released;
    const result = await run();
    if (loseReply) throw new Error("Mất phản hồi sau khi D1 đã ghi");
    return result;
  };
  const originals = new WeakMap<object, { stmt: D1PreparedStatement; hit: boolean }>();
  const wrap = (stmt: D1PreparedStatement, sql: string, params: unknown[] = []) => {
    const hit = match(sql, params);
    const method =
      (name: "raw" | "run" | "first" | "all") =>
      (...args: []) =>
        send(hit, () => (stmt[name] as (...args: []) => Promise<unknown>)(...args));
    const wrapped = {
      bind: (...values: unknown[]) => wrap(stmt.bind(...values), sql, values),
      raw: method("raw"),
      run: method("run"),
      first: method("first"),
      all: method("all"),
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, { stmt, hit });
    return wrapped;
  };
  const on = createDb({
    prepare: (sql: string) => wrap(env.DB.prepare(sql), sql),
    batch: (statements: D1PreparedStatement[]) => {
      const parts = statements.map((stmt) => originals.get(stmt)!);
      return send(
        parts.some((part) => part.hit),
        () => env.DB.batch(parts.map((part) => part.stmt)),
      );
    },
  } as unknown as D1Database);
  const result = createCheckout(env, on, { id: shop.appId, slug: shop.slug }, shop.user, input, ["polar"]).catch((error: unknown) => {
    if (error instanceof AppError) return { code: error.code };
    throw error;
  });
  await Promise.race([
    reached,
    result.then(() => {
      throw new Error("Chưa tới chốt D1 mà phiên đã kết thúc");
    }),
  ]);
  return { resume, result };
}

async function failFirst(shop: Shop, input: CreateCheckout) {
  silence();
  const polar = mockPolar({ "POST /v1/checkouts": broken });
  await api(shop, "POST", "/checkouts", input, 503);
  polar.restore();
  expect(await rowOf(shop, input)).toMatchObject({ status: "failed", url: null });
}

describe("checkout admission at the D1 write", () => {
  it("blocks another Pro purchase if the prior order closes between the subscription and open-session reads", async () => {
    const shop = await openWorkerShop();
    const paid = replay(shop, await buy(shop, "pro"))(proOrder[1]);
    const polar = mockPolar();
    const input = pro();
    const next = await stopAt(shop, input, (sql) => /from "billing_checkouts".*"status" in /i.test(sql));
    await deliver(paid);
    next.resume();
    expect(await next.result).toEqual({ code: "conflict" });
    expect(await rowOf(shop, input)).toBeUndefined();
    expect(polar.calls).toHaveLength(0);
  });

  for (const retry of [false, true]) {
    const write = retry ? update("creating") : insert;
    const phase = retry ? "retry" : "insert";
    it.each(["sales", "offer", "audience", "license"] as const)("checks %s again on " + phase, async (change) => {
      const shop = await openWorkerShop();
      await givePro(shop);
      const input = topUp();
      if (retry) await failFirst(shop, input);
      const before = await rowOf(shop, input);
      const polar = mockPolar();
      const request = await stopAt(shop, input, write);
      if (change === "sales") await sales(shop, false);
      if (change === "offer") await publish(shop.slug, { creditsPerUsd: 100_000 });
      if (change === "audience") {
        const settings = defaults("catalog");
        if (settings.scope !== "catalog") throw new Error("Thiếu danh mục");
        settings.value.audience = { mode: "selected", userIds: [crypto.randomUUID()] };
        await db.insert(studioVersions).values({
          appId: shop.appId,
          scope: "catalog",
          revision: 1,
          published: true,
          settings,
          actor: "admin",
          reason: "Thu hẹp nhóm",
        });
      }
      if (change === "license")
        await db.update(licenses).set({ status: "revoked" }).where(eq(licenses.userId, shop.user.id));
      request.resume();
      expect(await request.result).toEqual({ code: change === "license" ? "plan_required" : "service_paused" });
      expect(await rowOf(shop, input)).toEqual(before);
      expect(polar.calls.filter((call) => call.method === "POST")).toHaveLength(0);
      if (change === "sales") {
        await sales(shop, true);
        expect(await checkout(shop, input)).toHaveProperty("url");
      }
    });
  }

  it("does not retry a failed Pro request once a prior payment has activated a subscription", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    await failFirst(shop, input);
    const previous = await buy(shop, "pro");
    const paid = replay(shop, previous)(proOrder[1]);
    await db.update(billingCheckouts).set({ status: "expired" }).where(eq(billingCheckouts.id, previous.id));
    const polar = mockPolar();
    const retry = await stopAt(shop, input, update("creating"));
    await deliver(paid);
    retry.resume();
    expect(await retry.result).toEqual({ code: "conflict" });
    expect(await rowOf(shop, input)).toMatchObject({ status: "failed" });
    expect(polar.calls).toHaveLength(0);
  });

  it.each([5, 6])("checks the exact winning intent before replying after a sales close ($%i)", async (units) => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    const polar = mockPolar();
    const request = await stopAt(shop, input, insert);
    const winner = await checkout(shop, { ...input, units });
    await sales(shop, false);
    request.resume();
    expect(await request.result).toEqual(units === 5 ? winner : { code: "request_key_conflict" });
    expect(polar.calls).toHaveLength(1);
  });

  it("does not replay another buyer, app or organization's checkout with the same key", async () => {
    const shop = await openWorkerShop();
    const other = await openWorkerShop();
    const buyer = await newBuyer();
    const input = pro();
    const polar = mockPolar();
    const first = await checkout(shop, input);
    expect((await checkout({ ...shop, ...buyer }, input)).url).not.toBe(first.url);
    expect((await checkout({ ...other, user: shop.user, token: shop.token }, input)).url).not.toBe(first.url);
    const changed = { ...env, POLAR_ORGANIZATION_ID: crypto.randomUUID() } as Env;
    await expect(createCheckout(changed, db, { id: shop.appId, slug: shop.slug }, shop.user, input, ["polar"])).rejects.toMatchObject({
      code: "service_paused",
    });
    expect(polar.calls).toHaveLength(3);
  });

  it("blocks an email fallback if sales close before the second POST", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    silence();
    const polar = mockPolar({
      "POST /v1/checkouts": ({ body }) => (body["customer_email"] ? Response.json({}, { status: 422 }) : newCheckout()),
    });
    const fallback = await stopAt(
      shop,
      input,
      (sql) => /insert into "batch_guards"/i.test(sql) && /from billing_checkouts/i.test(sql),
    );
    await sales(shop, false);
    fallback.resume();
    expect(await fallback.result).toEqual({ code: "service_paused" });
    expect(await rowOf(shop, input)).toMatchObject({ status: "failed", url: null });
    expect(polar.calls).toHaveLength(1);
  });

  it("keeps a failed request retryable at the rate limit without allowing an extra new session", async () => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    await failFirst(shop, input);
    const polar = mockPolar();
    for (let i = 0; i < 9; i++) await checkout(shop, topUp());
    await api(shop, "POST", "/checkouts", topUp(), 429);
    const winner = await checkout(shop, input);
    expect(await checkout(shop, input)).toEqual(winner);
    expect(polar.calls).toHaveLength(10);
  });

  it("does not abandon a prior Pro attempt when sales close before the replacement commits", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    const polar = mockPolar();
    const slow = await stopAt(shop, input, insert);
    slow.resume(true);
    await expect(slow.result).rejects.toThrow();
    await expireLease(input);
    const old = await rowOf(shop, input);
    const replacement = await stopAt(shop, pro(), insert);
    await sales(shop, false);
    replacement.resume();
    expect(await replacement.result).toEqual({ code: "service_paused" });
    expect(await rowOf(shop, input)).toEqual(old);
    expect(polar.calls).toHaveLength(0);
    await sales(shop, true);
    expect((await checkout(shop, input)).id).toBe(old?.id);
    expect(polar.calls).toHaveLength(1);
  });

  it("replaces an abandoned Pro request only once and fences the previous key", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    const polar = mockPolar();
    const first = await stopAt(shop, input, insert);
    first.resume(true);
    await expect(first.result).rejects.toThrow();
    await expireLease(input);
    const fresh = pro();
    const current = await checkout(shop, fresh);
    expect(await rowOf(shop, input)).toMatchObject({ status: "failed", url: null });
    await api(shop, "POST", "/checkouts", input, 409);
    expect(await checkout(shop, fresh)).toEqual(current);
    expect(polar.calls).toHaveLength(1);
  });

  it("checks the paid Pro period at admission even when it was valid during the earlier read", async () => {
    const shop = await openWorkerShop();
    const paid = replay(shop, await buy(shop, "pro"))(proOrder[1]);
    const start = new Date(Date.now() - 3_600_000).toISOString();
    const end = new Date(Date.now() + 86_400_000).toISOString();
    await deliver({
      ...paid,
      data: {
        ...paid.data,
        items: [{ amount: 999, proration: false, start_timestamp: start, end_timestamp: end }],
        subscription: { ...(paid.data["subscription"] as object), current_period_start: start, current_period_end: end },
      },
    });
    const polar = mockPolar();
    const input = topUp();
    const request = await stopAt(shop, input, insert);
    const { account } = await readWallet(db, shop.appId, shop.user.id);
    await db
      .update(creditLots)
      .set({ revokedAt: new Date(Date.now() - 1000) })
      .where(eq(creditLots.accountId, account.id));
    request.resume();
    expect(await request.result).toEqual({ code: "plan_required" });
    expect(await rowOf(shop, input)).toBeUndefined();
    expect(polar.calls).toHaveLength(0);
  });
});

describe("checkout creation lease", () => {
  it("returns only the durable winner and credits its paid webhook once when an older response arrives late", async () => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    const a = newCheckout(),
      b = newCheckout();
    const responses = [a, b];
    const polar = mockPolar({ "POST /v1/checkouts": () => responses.shift() });
    const late = await stopAt(shop, input, update("open"));
    await expireLease(input);
    const winner = await checkout(shop, input);
    expect(winner.url).toBe(b.url);
    late.resume();
    expect(await late.result).toEqual(winner);
    await sales(shop, false);
    expect(await checkout(shop, input)).toEqual(winner);
    expect(await rowOf(shop, input)).toMatchObject({ status: "open", polarCheckoutId: b.id, url: b.url });
    expect(polar.calls).toHaveLength(2);
    const paid = replay(shop, { id: winner.id, polarId: b.id })(topUpOrder[1]);
    await deliver(paid);
    await deliver(paid);
    expect(await checkoutOf(shop, winner.id)).toMatchObject({ status: "paid", credits: 1_000_000 });
    const wallet = await readWallet(db, shop.appId, shop.user.id);
    expect(wallet.verified).toBe(true);
    expect(wallet.account.balance).toBe(1_000_000);
    expect(await db.select().from(creditEntries).where(eq(creditEntries.accountId, wallet.account.id))).toHaveLength(1);
  });

  it.each(["open", "failed"] as const)(
    "a stale %s write cannot change the successor while it is creating",
    async (status) => {
      const shop = await openWorkerShop();
      await givePro(shop);
      const input = topUp();
      silence();
      const responses = [status === "failed" ? broken() : newCheckout(), newCheckout()];
      const polar = mockPolar({ "POST /v1/checkouts": () => responses.shift() });
      const late = await stopAt(shop, input, update(status));
      await expireLease(input);
      const next = await stopAt(shop, input, update("open"));
      const owner = await rowOf(shop, input);
      late.resume();
      const stale = await late.result;
      const after = await rowOf(shop, input);
      next.resume();
      const winner = await next.result;
      expect(stale).toEqual({ code: "conflict" });
      expect(after).toEqual(owner);
      expect(await checkout(shop, input)).toEqual(winner);
      expect(polar.calls).toHaveLength(2);
    },
  );

  it("returns the durable winner after an older failure, even if sales are now closed", async () => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    silence();
    const responses = [broken(), newCheckout()];
    const polar = mockPolar({ "POST /v1/checkouts": () => responses.shift() });
    const failure = await stopAt(shop, input, update("failed"));
    await expireLease(input);
    const winner = await checkout(shop, input);
    await sales(shop, false);
    failure.resume();
    expect(await failure.result).toEqual(winner);
    expect(await checkout(shop, input)).toEqual(winner);
    expect(polar.calls).toHaveLength(2);
  });

  it("does not replace a closed checkout when the paid order wins via checkout_ref", async () => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    const created = newCheckout();
    const polar = mockPolar({ "POST /v1/checkouts": () => created });
    const late = await stopAt(shop, input, update("open"));
    const row = await rowOf(shop, input);
    if (!row) throw new Error("Thiếu phiên");
    const paid = replay(shop, { id: row.id, polarId: created.id })(topUpOrder[1]);
    await deliver(paid);
    late.resume();
    expect(await late.result).toEqual({ code: "conflict" });
    expect(await rowOf(shop, input)).toMatchObject({ status: "closed", url: null });
    await api(shop, "POST", "/checkouts", input, 409);
    expect(await checkoutOf(shop, row.id)).toMatchObject({ status: "paid", credits: 1_000_000 });
    expect(polar.calls).toHaveLength(1);
  });

  it("keeps a reclaimed request retryable after a mismatched response without resurrecting a stale URL", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    silence();
    const winner = newCheckout();
    const responses = [
      newCheckout(),
      { ...newCheckout(), external_customer_id: crypto.randomUUID() },
      { ...newCheckout(), organization_id: crypto.randomUUID() },
      { ...newCheckout(), product_id: crypto.randomUUID() },
      { ...newCheckout(), metadata: { checkout_ref: crypto.randomUUID() } },
      winner,
    ];
    const polar = mockPolar({ "POST /v1/checkouts": () => responses.shift() });
    const late = await stopAt(shop, input, update("open"));
    await expireLease(input);
    await api(shop, "POST", "/checkouts", input, 503);
    late.resume();
    expect(await late.result).toEqual({ code: "conflict" });
    for (let i = 0; i < 3; i++) await api(shop, "POST", "/checkouts", input, 503);
    expect(await rowOf(shop, input)).toMatchObject({ status: "failed", url: null, polarCheckoutId: null });
    expect((await checkout(shop, input)).url).toBe(winner.url);
    expect(polar.calls).toHaveLength(6);
  });

  it("retains the committed session on a lost D1 reply", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    const polar = mockPolar();
    silence();
    const request = await stopAt(shop, input, update("open"));
    request.resume(true);
    const replayed = await checkout(shop, input);
    expect(await request.result).toEqual(replayed);
    expect(polar.calls).toHaveLength(1);
  });

  it("reuses the same intent after a lost Polar reply and refuses to sell an unpublished price", async () => {
    const shop = await openWorkerShop();
    await givePro(shop);
    const input = topUp();
    silence();
    const lost = mockPolar({
      "POST /v1/checkouts": () => {
        throw new TypeError("Mất phản hồi của Polar");
      },
    });
    await api(shop, "POST", "/checkouts", input, 503);
    const original = await rowOf(shop, input);
    expect(original).toMatchObject({ status: "failed", url: null });
    lost.restore();
    const polar = mockPolar();
    await sales(shop, false);
    await api(shop, "POST", "/checkouts", input, 503);
    await sales(shop, true);
    const session = await checkout(shop, input);
    expect(session.id).toBe(original?.id);
    expect(polar.calls).toHaveLength(1);
    polar.restore();

    const other = topUp();
    await failFirst(shop, other);
    const next = mockPolar();
    await publish(shop.slug, { creditsPerUsd: 100_000 });
    expect(await checkout(shop, input)).toEqual(session);
    await api(shop, "POST", "/checkouts", other, 409);
    expect(next.calls.filter((call) => call.method === "POST")).toHaveLength(0);
    const fresh = topUp();
    await checkout(shop, fresh);
    expect((await rowOf(shop, fresh))?.unitCredits).toBe(100_000);
  });

  it("can reclaim its own stale Pro lease immediately after the insert reply was lost", async () => {
    const shop = await openWorkerShop();
    const input = pro();
    const polar = mockPolar();
    const request = await stopAt(shop, input, insert);
    request.resume(true);
    await expect(request.result).rejects.toThrow();
    await expireLease(input);
    const resumed = await checkout(shop, input);
    expect(await checkout(shop, input)).toEqual(resumed);
    expect(polar.calls).toHaveLength(1);
  });
});
