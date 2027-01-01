import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { AiAccess, BillingOffer, BillingEvent, BillingIssue, BillingOrderPage, License } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, it, vi } from "vitest";
import worker, { Admin } from "../src/index.ts";
import { createCheckout } from "../src/services/billing/checkouts.ts";
import { getOffers } from "../src/services/billing/offers.ts";
import { requireApp } from "../src/services/apps.ts";
import { billingEvents, billingIssues, billingOrders, creditEntries, creditLots } from "../src/db/schema/index.ts";
import { describeError } from "../src/services/billing/providers/errors.ts";
import { assertPolarUrl, polarConfig } from "../src/services/billing/providers/polar/config.ts";
import { readWallet } from "../src/services/studio-access.ts";
import {
  api,
  buy,
  db,
  envelope,
  mockPolar,
  newBuyer,
  openWorkerShop,
  replay,
  type Shop,
  sign,
} from "./billing-helpers.ts";
import {
  dispute,
  disputedOrder,
  firstRefund,
  proOrder,
  type Recorded,
  renewalOrder,
  secondRefund,
  subscription,
  topUpOrder,
} from "./fixtures/polar-events.ts";
import { admin, createTestApp } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function call(path: string, init: RequestInit<IncomingRequestCfProperties> = {}, bindings: Env = env) {
  const ctx = createExecutionContext();
  const response = await worker.fetch(new Request(new URL(path, bindings.API_ORIGIN), init), bindings, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const webhook = "/v1/webhooks/polar";
async function deliver(event: Recorded, id?: string) {
  const body = envelope(event);
  const result = await call(webhook, { method: "POST", body, headers: await sign(body, { id }) });
  expect(result.status).toBe(202);
}

const me = (shop: Shop) => `/v1/me/apps/${shop.slug}`;
async function access(shop: Shop) {
  const res = await call(me(shop) + "/ai/access", { headers: { Authorization: "Bearer " + shop.token } });
  expect(res.status).toBe(200);
  return (await res.json()) as AiAccess;
}

async function cron(bindings: Env = env) {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController(), bindings, ctx);
  await waitOnExecutionContext(ctx);
}

it("Worker nhận đơn sandbox, cấp Pro, nạp và hoàn trên sổ thật đúng một lần", async () => {
  // Tua đồng hồ vào kỳ của bản ghi đã ẩn danh. Không cần license cấp tay để mở nạp.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-26T08:05:10Z") });
  const shop = await openWorkerShop();
  expect(await access(shop)).toMatchObject({ plan: "free", availableCredits: 0 });
  const pro = replay(shop, await buy(shop, "pro"));
  await deliver(pro(subscription[0]));
  expect((await access(shop)).plan).toBe("free");
  const paid = pro(proOrder[1]);
  const key = "msg_" + crypto.randomUUID();
  await Promise.all([deliver(paid, key), deliver(paid, key), deliver(paid)]);
  await deliver(pro(proOrder[2]));
  expect(await access(shop)).toMatchObject({ plan: "pro", periodCredits: 2_800_000, availableCredits: 2_800_000 });
  const top = replay(shop, await buy(shop, "topup", 5));
  await deliver(top(topUpOrder[1]));
  expect(await access(shop)).toMatchObject({ availableCredits: 3_800_000, topUpCredits: 1_000_000 });
  await deliver(top(firstRefund[0]));
  await deliver(top(firstRefund[1]));
  expect((await access(shop)).availableCredits).toBe(3_400_000);
  await deliver(top(topUpOrder[4]));
  await deliver(top(secondRefund[0]));
  expect((await access(shop)).availableCredits).toBe(2_800_000);
  const wallet = await readWallet(db, shop.appId, shop.user.id);
  expect(wallet.verified).toBe(true);
  const entries = await db.select().from(creditEntries).where(eq(creditEntries.accountId, wallet.account.id));
  expect(entries.map((entry) => entry.amount).sort((a, b) => a - b)).toEqual([
    -600_000, -400_000, 1_000_000, 2_800_000,
  ]);

  const contested = replay(shop, await buy(shop, "topup", 7));
  await deliver(contested(disputedOrder[1]));
  expect((await access(shop)).availableCredits).toBe(4_200_000);
  await deliver(contested(dispute[0]));
  expect(await access(shop)).toMatchObject({ availableCredits: 2_800_000, lockedCredits: 1_400_000 });
  await deliver(contested(dispute[1]));
  expect(await access(shop)).toMatchObject({ availableCredits: 2_800_000, lockedCredits: 0 });
  await deliver(pro(subscription[4]));
  await deliver(pro(subscription[2]));
  vi.setSystemTime(new Date("2026-12-26T08:24:00Z"));
  expect(await access(shop)).toMatchObject({ plan: "free", availableCredits: 0, expiredCredits: 2_800_000 });
});

it("cron nhận lại đơn bị mất webhook, gia hạn sớm không cộng trước hoặc cấp trùng kỳ", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-26T08:05:10Z") });
  const shop = await openWorkerShop();
  const pro = replay(shop, await buy(shop, "pro"));
  const first = pro(proOrder[2]);
  const polar = mockPolar({
    "GET /v1/orders": () => ({ items: [first.data], pagination: { total_count: 1, max_page: 1 } }),
  });
  await cron();
  polar.restore();
  expect((await access(shop)).availableCredits).toBe(2_800_000);
  // Kỳ ở sandbox được rút ngắn. Đặt mốc gia hạn đúng lúc hết kỳ đầu để thử ranh giới.
  const next = pro(renewalOrder[0], {
    items: [
      {
        amount: 999,
        proration: false,
        start_timestamp: "2027-01-26T08:04:51.590790Z",
        end_timestamp: "2027-02-26T08:04:51.590790Z",
      },
    ],
  });
  await deliver(next);
  await deliver(next);
  await deliver({ ...next, data: { ...next.data, id: crypto.randomUUID() } });
  const wallet = await readWallet(db, shop.appId, shop.user.id);
  expect(wallet.access.availableCredits).toBe(2_800_000);
  const lots = await db.select().from(creditLots).where(eq(creditLots.accountId, wallet.account.id));
  expect(lots).toHaveLength(2);
  expect(lots.filter((l) => l.activated)).toHaveLength(1);
  const orders = await admin<BillingOrderPage>("GET", "/apps/" + shop.slug + "/billing/orders");
  expect(orders.items.map((o) => o.fulfillment).sort()).toEqual(["granted", "granted", "review"]);
  expect((await readWallet(db, shop.appId, shop.user.id, new Date("2027-01-26T08:04:51.590Z"))).access).toMatchObject({
    periodCredits: 2_800_000,
    availableCredits: 2_800_000,
    expiredCredits: 2_800_000,
  });
});

it("cách ly đơn chưa đối chiếu và không để ứng dụng khác xem, thử lại hoặc đối soát thay", async () => {
  const a = await openWorkerShop();
  const b = await openWorkerShop();
  const mine = replay(a, await buy(a, "pro"))(proOrder[2]);
  const other = replay(b, await buy(b, "pro"))(proOrder[2]);
  const unknown = {
    ...mine,
    data: { ...mine.data, id: crypto.randomUUID(), checkout_id: crypto.randomUUID(), metadata: {}, subscription: null },
  };
  await deliver(unknown);
  const quarantined = await db
    .select()
    .from(billingOrders)
    .where(eq(billingOrders.polarOrderId, unknown.data.id))
    .get();
  expect(quarantined).toMatchObject({ appId: null, fulfillment: "review", credits: 0 });
  const issue = await db.select().from(billingIssues).where(eq(billingIssues.orderId, quarantined!.id)).get();
  expect(issue?.appId).toBeNull();
  const rawEvent = await db.select().from(billingEvents).where(eq(billingEvents.polarId, unknown.data.id)).get();
  expect(rawEvent?.appId).toBeNull();

  const root = (s: Shop) => "/apps/" + s.slug + "/billing";
  const reason = "Đối chiếu theo ứng dụng";
  for (const shop of [a, b]) {
    const base = root(shop);
    expect(await admin("GET", base + "/orders")).toMatchObject({ items: [] });
    expect(await admin("GET", base + "/overview")).toMatchObject({ openIssues: 0, pendingEvents: 0 });
    expect(await admin("GET", base + "/issues")).toEqual([]);
    expect(await admin("GET", base + "/events")).toEqual([]);
    await admin("GET", base + "/orders/" + quarantined!.id, undefined, 404);
    await admin("POST", base + "/orders/" + quarantined!.id + "/resync", { reason }, 404);
    await admin("POST", base + "/issues/" + issue!.id + "/resolve", { action: "dismiss", reason }, 404);
    await admin("POST", base + "/events/" + rawEvent!.id + "/retry", { reason }, 404);
  }

  const polar = mockPolar({
    "GET /v1/orders": () => ({
      items: [mine.data, other.data, unknown.data],
      pagination: { total_count: 3, max_page: 1 },
    }),
  });
  expect(await admin("POST", root(a) + "/reconcile", { reason })).toEqual({
    scanned: 1,
    changed: 1,
    processed: 1,
    done: true,
  });
  expect((await admin<BillingOrderPage>("GET", root(b) + "/orders")).items).toEqual([]);
  const [order] = (await admin<BillingOrderPage>("GET", root(a) + "/orders")).items;
  expect(order?.polarOrderId).toBe(mine.data.id);
  await admin("GET", root(b) + "/orders/" + order!.id, undefined, 404);
  await admin("POST", root(b) + "/orders/" + order!.id + "/resync", { reason }, 404);
  const [event] = await admin<BillingEvent[]>("GET", root(a) + "/events");
  expect(event?.polarId).toBe(mine.data.id);
  expect(await admin("GET", root(b) + "/events")).toEqual([]);
  await admin("POST", root(b) + "/events/" + event!.id + "/retry", { reason }, 404);
  await cron();
  polar.restore();
  expect((await admin<BillingOrderPage>("GET", root(b) + "/orders")).items.map((o) => o.polarOrderId)).toEqual([
    other.data.id,
  ]);

  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await deliver({ ...mine, data: { ...mine.data, net_amount: "999" } });
  const [failed] = await admin<BillingIssue[]>("GET", root(a) + "/issues");
  expect(failed?.kind).toBe("event_failed");
  expect(await admin("GET", root(b) + "/issues")).toEqual([]);
  await admin("POST", root(b) + "/issues/" + failed!.id + "/resolve", { action: "retry", reason }, 404);
});

it("Access vẫn quản lý được license cũ, quyền ví, AI và thanh toán vẫn phải cấp riêng", async () => {
  const slug = await createTestApp();
  const { user } = await newBuyer();
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const issuer = "https://" + crypto.randomUUID() + ".example.com";
  const keys = { keys: [{ ...(await exportJWK(publicKey)), alg: "RS256" }] };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (resource) => {
    expect(new Request(resource).url).toBe(issuer + "/cdn-cgi/access/certs");
    return Response.json(keys);
  });
  const signIdentity = (email: string) =>
    new SignJWT({ email })
      .setProtectedHeader({ alg: "RS256" })
      .setIssuer(issuer)
      .setAudience("cms")
      .setExpirationTime("30m")
      .sign(privateKey);
  const actor = "staff@example.org";
  const assertion = await signIdentity(actor);
  const bindings: Env = {
    ...env,
    ENVIRONMENT: "production",
    ACCESS_TEAM_DOMAIN: issuer,
    ACCESS_AUD: "cms",
    POLAR_ENABLED: "0",
    POLAR_ENVIRONMENT: "production",
    POLAR_ORGANIZATION_ID: "",
    POLAR_ACCESS_TOKEN: "",
    POLAR_WEBHOOK_SECRET: "",
    AI_ADMIN_GRANTS: "",
  };
  async function request(path: string, method: string, body?: object, identity = assertion) {
    const ctx = createExecutionContext();
    const response = await new Admin(ctx, bindings).fetch(
      new Request("https://cms.example.org/api/apps/" + slug + "/" + path, {
        method,
        headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": identity },
        body: JSON.stringify(body),
      }),
    );
    await waitOnExecutionContext(ctx);
    return response;
  }
  const license = { email: user.email, plan: "pro", expiresAt: null };
  expect((await request("licenses", "POST", license, "")).status).toBe(401);
  expect((await request("licenses", "POST", license, await signIdentity(""))).status).toBe(401);
  const created = await request("licenses", "POST", license);
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as License;
  expect((await request("licenses/" + id, "PATCH", { status: "revoked", plan: "pro", expiresAt: null })).status).toBe(
    200,
  );
  expect(
    (
      await request("credits/grants", "POST", {
        requestKey: crypto.randomUUID(),
        email: user.email,
        amount: 1,
        note: "",
      })
    ).status,
  ).toBe(403);
  for (const path of ["ai/connections", "billing/overview", "billing/orders", "billing/events"]) {
    expect((await request(path, "GET")).status).toBe(403);
    expect((await request(path, "GET", undefined, "")).status).toBe(401);
  }
  expect((await request("billing/offers/init", "POST")).status).toBe(403);

  // Quyền quản trị cấp cho đúng email và UUID. Cho phép quản trị khi chưa mở bán.
  const app = await requireApp(db, slug);
  const roles = ["view", "edit", "secrets", "publish", "review"];
  bindings.AI_MASTER_KEY = crypto.getRandomValues(new Uint8Array(32)).toBase64();
  bindings.AI_ADMIN_GRANTS = JSON.stringify({ [actor]: { [crypto.randomUUID()]: roles } });
  expect(await (await request("ai/permissions", "GET")).json()).toEqual([]);
  bindings.AI_ADMIN_GRANTS = JSON.stringify({ [actor]: { [app.id]: roles } });
  expect(await (await request("ai/permissions", "GET")).json()).toEqual(roles);
  expect((await request("ai/connections", "GET")).status).toBe(200);
  expect(await (await request("ai/safety", "GET")).json()).toMatchObject({ paused: true, revision: 0 });
  expect(await (await request("billing/overview", "GET")).json()).toMatchObject({
    allowedByConfig: false,
    selling: false,
    salesEnabled: false,
  });
  const prices = "billing/offers";
  const init = prices + "/init";
  const initialized = await request(init, "POST");
  expect(initialized.status).toBe(200);
  const [draft] = (await initialized.json()) as BillingOffer[];
  expect(draft).toMatchObject({ unbound: true, environment: "production", revision: 1 });
  const path = prices + "/" + draft!.id;
  const reason = "Điều chỉnh mức nạp";
  const values = { ...draft!.values, minTopUpUsd: 9, proPriceCents: 1550, feeEstimateBps: 120 };
  const edit = { revision: 1, reason, values };
  expect((await request(path, "PATCH", edit, "")).status).toBe(401);
  bindings.AI_ADMIN_GRANTS = JSON.stringify({ [actor]: { [app.id]: ["view"] } });
  expect((await request(path, "PATCH", edit)).status).toBe(403);
  expect((await request(prices, "POST", { reason, values })).status).toBe(403);
  bindings.AI_ADMIN_GRANTS = JSON.stringify({ [actor]: { [app.id]: roles } });
  expect((await request(path, "PATCH", edit)).status).toBe(200);
  expect((await request(path, "PATCH", edit)).status).toBe(409);
  expect(await(await request(init, "POST")).json()).toMatchObject([{ revision: 2, values }]);
  expect((await request(prices, "POST", { values, reason })).status).toBe(201);
  expect(await(await request(prices, "GET")).json()).toMatchObject([{ version: 2 }, { version: 1 }]);
  expect(
    await env.DB.prepare("SELECT count(*) AS n FROM billing_audit WHERE appId=? AND actor=? AND reason=?")
      .bind(app.id, actor, reason)
      .first("n"),
  ).toBe(2);
  expect((await request(path + "/check", "POST")).status).toBe(503);
  expect((await request(path + "/publish", "POST", { revision: 2, reason })).status).toBe(503);
  expect((await request("billing/sales", "PUT", { enabled: true, reason })).status).toBe(503);
  expect(await getOffers(bindings, db, app.id, user.id, ["polar"])).toMatchObject({
    enabled: false,
    proPriceCents: 999,
    minTopUpUsd: 5,
  });
  await expect(
    createCheckout(bindings, db, app, user, { kind: "pro", requestKey: crypto.randomUUID() }, ["polar"]),
  ).rejects.toMatchObject({ code: "service_paused" });
  const filter = { from: "2026-12-01", to: "2026-12-31" };
  expect((await request("reports/query", "POST", filter)).status).toBe(200);
  const other = await signIdentity("other@example.org");
  expect((await request("reports/query", "POST", filter, other)).status).toBe(403);
  expect((await request("ai/connections", "GET", undefined, other)).status).toBe(403);
  expect((await request("billing/overview", "GET", undefined, other)).status).toBe(403);
});

it("chặn truy cập ẩn danh, sai chủ phiên và không cấp cổng khách hàng cho đơn sai người", async () => {
  const shop = await openWorkerShop();
  const id = crypto.randomUUID();
  const input = { kind: "pro", requestKey: crypto.randomUUID() };
  for (const path of ["/billing/offers", "/billing/checkouts/" + id, "/credits", "/ai/access", "/ai/catalog"]) {
    expect((await call(me(shop) + path)).status).toBe(401);
  }
  for (const path of ["/billing/portal", "/billing/checkouts"]) {
    expect(
      (
        await call(me(shop) + path, {
          method: "POST",
          body: JSON.stringify(input),
          headers: { "Content-Type": "application/json" },
        })
      ).status,
    ).toBe(401);
  }
  expect((await call("/api/apps/" + shop.slug + "/billing/orders")).status).toBe(404);
  const purchase = await buy(shop, "pro");
  const stranger = { ...shop, ...(await newBuyer()) };
  await api(stranger, "GET", "/checkouts/" + purchase.id, undefined, 404);
  const step = replay(shop, purchase)(proOrder[1]);
  const customer = { organization_id: env.POLAR_ORGANIZATION_ID, external_id: stranger.user.id };
  await deliver({ ...step, data: { ...step.data, customer } });
  await api(shop, "POST", "/portal", undefined, 404);
  await api(stranger, "POST", "/portal", undefined, 404);
  expect((await access(shop)).plan).toBe("free");
});

it("xác minh webhook thử của dev-sandbox mà không ghi sự kiện hoặc cấp credit", async () => {
  const body = JSON.stringify({ type: "sandbox.ping", timestamp: new Date().toISOString(), data: {} });
  const headers = await sign(body);
  const events = await db.select().from(billingEvents);
  const entries = await db.select().from(creditEntries);
  expect((await call(webhook, { method: "POST", body: body + " ", headers })).status).toBe(403);
  expect((await call(webhook, { method: "POST", body, headers })).status).toBe(202);
  expect(await db.select().from(billingEvents)).toEqual(events);
  expect(await db.select().from(creditEntries)).toEqual(entries);
});

it("kiểm tra chữ ký trên nguyên văn UTF-8, không lộ dữ liệu và không nhận giao dịch khi tắt", async () => {
  const shop = await openWorkerShop();
  const step = replay(shop, await buy(shop, "pro"))(proOrder[1]);
  const body = envelope(step);
  const signed = await sign(body);
  const post = (payload: BodyInit, headers = signed, bindings: Env = env) =>
    call(webhook, { method: "POST", body: payload, headers }, bindings);
  expect((await post("\uFEFF" + body)).status).toBe(403);
  expect((await post(new Uint8Array([255, 123, 125]))).status).toBe(400);
  expect((await post(body, { ...signed, "webhook-timestamp": signed["webhook-timestamp"] + ".1" })).status).toBe(403);
  const disabled: Env = { ...env, POLAR_ENABLED: "0" };
  expect((await post(body, signed, disabled)).status).toBe(404);
  const polar = mockPolar();
  await cron(disabled);
  expect(polar.calls).toHaveLength(0);
  expect(await db.select().from(billingEvents).where(eq(billingEvents.polarId, step.data.id))).toEqual([]);
  expect(polarConfig(disabled)).toBeNull();
  expect(() => polarConfig({ ...env, ENVIRONMENT: "production" })).toThrow();
  expect(() => assertPolarUrl("https://example.org/x", "production")).toThrow();
  expect(() => assertPolarUrl("https://user@polar.sh/x", "production")).toThrow();
  const marker = "billing-private-fixture";
  expect(describeError(new Error(marker, { cause: new Error(marker) }))).not.toContain(marker);
  await deliver(step);
  const events = await admin<BillingEvent[]>("GET", "/apps/" + shop.slug + "/billing/events");
  expect(events).toHaveLength(1);
  expect(events[0]).not.toHaveProperty("signature");
  expect(events[0]).not.toHaveProperty("body");
  expect(JSON.stringify(events)).not.toContain(shop.user.email);
});
