import type {
  BillingOffer,
  BillingOffers,
  BillingOrderPage,
  BillingOrder,
  BillingOrderDetail,
  CheckoutSession,
  CheckoutState,
  OfferValues,
  User,
} from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterAll, expect, vi } from "vitest";
import { createDb, type Db } from "../src/db/client.ts";
import { user } from "../src/db/schema/index.ts";
import { type BillingLedger, bindLedger } from "../src/services/billing/ledger.ts";
import { DEFAULT_OFFER } from "../src/services/billing/offers.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";
import { ORGANIZATION, PRO_PRODUCT, type Recorded, TOPUP_PRODUCT } from "./fixtures/polar-events.ts";

// Chặn mạng cả khi có sự kiện đến trước đơn và Worker tự hỏi lại Polar.
vi.stubGlobal("fetch", async () => {
  throw new Error("Chưa cấu hình phản hồi thử cho Polar");
});
afterAll(() => vi.unstubAllGlobals());

export const db = createDb(env.DB);
const { POLAR_WEBHOOK_SECRET } = env as Env & { POLAR_WEBHOOK_SECRET: string };

// ─── Ví giả, nhưng ràng buộc là thật của D1 ──────────────────────────────────

const lots = sqliteTable("test_lots", {
  orderKey: text().primaryKey(),
  accountId: text().notNull(),
  kind: text().notNull(),
  amount: integer().notNull(),
  valueCents: integer().notNull(),
  offerVersion: text().notNull(),
  remaining: integer().notNull(),
  held: integer().notNull().default(0),
  spent: integer().notNull().default(0),
  reversed: integer().notNull().default(0),
  frozen: integer({ mode: "boolean" }).notNull().default(false),
  startsAt: integer({ mode: "timestamp_ms" }),
  endsAt: integer({ mode: "timestamp_ms" }),
});
const reversals = sqliteTable("test_reversals", { key: text().primaryKey(), amount: integer().notNull() });

export async function connectTestLedger(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS test_lots (orderKey TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL,
      amount INTEGER NOT NULL, valueCents INTEGER NOT NULL, offerVersion TEXT NOT NULL, remaining INTEGER NOT NULL CHECK (remaining >= 0),
      held INTEGER NOT NULL DEFAULT 0, spent INTEGER NOT NULL DEFAULT 0, reversed INTEGER NOT NULL DEFAULT 0,
      frozen INTEGER NOT NULL DEFAULT 0, startsAt INTEGER, endsAt INTEGER)`),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS test_reversals (key TEXT PRIMARY KEY, amount INTEGER NOT NULL)"),
  ]);
  bindLedger(ledger);
}

export const ledger: BillingLedger = {
  account: async (_db, appId, userId) => `${appId}/${userId}`,
  lock: async () => [],
  grant: (db, { period, ...lot }) => [
    db.insert(lots).values({ ...lot, remaining: lot.amount, startsAt: period?.startsAt ?? null, endsAt: period?.endsAt ?? null }),
  ],
  reverse: (db, { orderKey, adjustmentKey, amount }) => [
    db.insert(reversals).values({ key: adjustmentKey, amount }),
    db
      .update(lots)
      .set({ remaining: sql`${lots.remaining} - ${amount}`, reversed: sql`${lots.reversed} + ${amount}` })
      .where(eq(lots.orderKey, orderKey)),
  ],
  endPeriod: (db, { orderKey, endsAt }) => [db.update(lots).set({ endsAt }).where(eq(lots.orderKey, orderKey))],
  freeze: (db, { orderKey, frozen }) => [db.update(lots).set({ frozen }).where(eq(lots.orderKey, orderKey))],
  lot: async (db, _accountId, orderKey) => {
    const lot = await db.select().from(lots).where(eq(lots.orderKey, orderKey)).get();
    return lot
      ? { amount: lot.amount, remaining: lot.remaining, held: lot.held, spent: lot.spent, reversed: lot.reversed, expired: 0 }
      : null;
  },
};

export const lotsOf = (shop: Shop) =>
  db
    .select()
    .from(lots)
    .where(eq(lots.accountId, `${shop.appId}/${shop.user.id}`));
/** Giả lập job AI đã dùng hoặc đang giữ credit của đúng lô này. */
export const spendLot = (orderKey: string, change: { spent?: number; held?: number }) =>
  db
    .update(lots)
    .set({
      remaining: sql`${lots.remaining} - ${(change.spent ?? 0) + (change.held ?? 0)}`,
      spent: sql`${lots.spent} + ${change.spent ?? 0}`,
      held: sql`${lots.held} + ${change.held ?? 0}`,
    })
    .where(eq(lots.orderKey, orderKey));

// ─── Polar giả ───────────────────────────────────────────────────────────────

export interface PolarCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
}
type Handler = (call: PolarCall) => unknown;

const price = { is_archived: false, price_currency: "usd", tax_behavior: "exclusive" };
const product = { organization_id: ORGANIZATION, is_archived: false, trial_interval: null, name: "Emotion" };
/** Rút gọn từ hai sản phẩm thật đã tạo ở sandbox. */
export const products: Record<string, Record<string, unknown>> = {
  [PRO_PRODUCT]: {
    ...product,
    id: PRO_PRODUCT,
    recurring_interval: "month",
    recurring_interval_count: 1,
    prices: [{ ...price, amount_type: "fixed", price_amount: 999 }],
  },
  [TOPUP_PRODUCT]: {
    ...product,
    id: TOPUP_PRODUCT,
    recurring_interval: null,
    prices: [{ ...price, amount_type: "unit_based", minimum_units: 1, tiers: { tiers: [{ bound: 1000, unit_amount: "100" }] } }],
  },
};

/** Trả lời thay Polar. Gọi tới bất kỳ máy chủ nào khác sandbox là hỏng test. */
export function mockPolar(handlers: Record<string, Handler> = {}) {
  const calls: PolarCall[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    expect(url.origin).toBe("https://sandbox-api.polar.sh");
    expect(request.headers.get("authorization")).toBe("Bearer polar_oat_test_only");
    const text = await request.text();
    const call = {
      method: request.method,
      path: url.pathname.replace(/\/$/, ""),
      query: url.searchParams,
      body: text ? JSON.parse(text) : {},
    };
    calls.push(call);
    const custom = handlers[`${call.method} ${call.path}`];
    const id = call.path.split("/").at(-1) ?? "";
    const result = custom
      ? custom(call)
      : call.method === "POST" && call.path === "/v1/checkouts"
        ? newCheckout()
        : call.path.startsWith("/v1/products/")
          ? (products[id] ?? new Response("{}", { status: 404 }))
          : call.method === "GET"
            ? { items: [], pagination: { total_count: 0, max_page: 0 } }
            : new Response("{}", { status: 500 });
    return result instanceof Response ? result : Response.json(result, { status: call.method === "POST" ? 201 : 200 });
  });
  return { calls, restore: () => spy.mockRestore() };
}

export const newCheckout = () => {
  const id = crypto.randomUUID();
  return {
    id,
    url: `https://sandbox.polar.sh/checkout/${id}`,
    organization_id: ORGANIZATION,
    status: "open",
    created_at: new Date().toISOString(),
    modified_at: null,
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  };
};

// ─── Cửa hàng ────────────────────────────────────────────────────────────────

export interface Shop {
  slug: string;
  appId: string;
  user: User;
  token: string;
  offer: BillingOffer;
}

export const offerValues = (values: Partial<OfferValues> = {}): OfferValues => ({
  ...DEFAULT_OFFER,
  proProductId: PRO_PRODUCT,
  topUpProductId: TOPUP_PRODUCT,
  ...values,
});

export async function publish(slug: string, values: Partial<OfferValues> = {}): Promise<BillingOffer> {
  const draft = await admin<BillingOffer>("POST", `/apps/${slug}/billing/offers`, { values: offerValues(values), reason: "Bản thử" }, 201);
  return admin("POST", `/apps/${slug}/billing/offers/${draft.id}/publish`, { revision: draft.revision, reason: "Công bố thử" });
}

export async function openShop(): Promise<Shop> {
  await connectTestLedger();
  return openWorkerShop();
}

/** Dùng đúng ví Worker đã kết nối. Chỉ giả lập HTTP tới Polar. */
export async function openWorkerShop(): Promise<Shop> {
  const slug = await createTestApp();
  const buyer = await newBuyer();
  const polar = mockPolar();
  const offer = await publish(slug);
  await admin("PUT", `/apps/${slug}/billing/sales`, { enabled: true, reason: "Mở bán thử" });
  polar.restore();
  const app = await env.DB.prepare("SELECT id FROM apps WHERE slug = ?").bind(slug).first<{ id: string }>();
  return { slug, appId: app?.id ?? "", ...buyer, offer };
}

export async function newBuyer(): Promise<Pick<Shop, "user" | "token">> {
  const email = `buyer-${crypto.randomUUID()}@example.com`;
  const token = await signIn(email);
  const row = await db.select().from(user).where(eq(user.email, email)).get();
  if (!row) throw new Error("buyer missing");
  return { token, user: { id: row.id, email, name: row.name, createdAt: row.createdAt.toISOString() } };
}

export const givePro = (shop: Shop) =>
  admin("POST", `/apps/${shop.slug}/licenses`, { email: shop.user.email, plan: "pro", expiresAt: null }, 201);

export async function api<T>(shop: Shop, method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await publicFetch(`/v1/me/apps/${shop.slug}/billing${path}`, {
    method,
    headers: { Authorization: `Bearer ${shop.token}`, "Content-Type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return JSON.parse(text) as T;
}
export const offersOf = (shop: Shop) => api<BillingOffers>(shop, "GET", "/offers");
export const checkoutOf = (shop: Shop, id: string) => api<CheckoutState>(shop, "GET", `/checkouts/${id}`);

export interface Purchase {
  id: string;
  polarId: string;
}
/** Mở phiên mua qua API thật với Polar giả. */
export async function buy(shop: Shop, kind: "pro" | "topup", units?: number): Promise<Purchase> {
  const polarId = crypto.randomUUID();
  const polar = mockPolar({ "POST /v1/checkouts": () => ({ ...newCheckout(), id: polarId }) });
  try {
    const session = await api<CheckoutSession>(shop, "POST", "/checkouts", { requestKey: crypto.randomUUID(), kind, units });
    return { id: session.id, polarId };
  } finally {
    polar.restore();
  }
}

// ─── Sự kiện ─────────────────────────────────────────────────────────────────

const KEEP = new Set([ORGANIZATION, PRO_PRODUCT, TOPUP_PRODUCT]);
const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/g;

/** Gắn bản ghi thật vào người mua và phiên của test này. Mọi mã khác được đổi mới, nhất quán trong một kịch bản. */
export function replay(shop: Shop, purchase: Purchase) {
  const ids = new Map<string, string>();
  return (recorded: Recorded | undefined, change: Record<string, unknown> = {}): Recorded => {
    if (!recorded) throw new Error("no such recorded step");
    const { checkout_id } = recorded.data;
    if (typeof checkout_id === "string") ids.set(checkout_id, purchase.polarId);
    const { checkout_ref } = (recorded.data["metadata"] ?? {}) as { checkout_ref?: string };
    if (checkout_ref) ids.set(checkout_ref, purchase.id);
    const text = JSON.stringify(recorded)
      .replace(UUID, (id) => {
        if (KEEP.has(id)) return id;
        const mapped = ids.get(id) ?? crypto.randomUUID();
        ids.set(id, mapped);
        return mapped;
      })
      .replaceAll(/sandbox-user(-b)?-ai-polar-26/g, shop.user.id);
    const event = JSON.parse(text) as Recorded;
    return { ...event, data: { ...event.data, ...change } };
  };
}

export async function sign(body: string, { id = `msg_${crypto.randomUUID()}`, at = Date.now(), secret = POLAR_WEBHOOK_SECRET } = {}) {
  const seconds = String(Math.floor(at / 1000));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${seconds}.${body}`));
  return { "webhook-id": id, "webhook-timestamp": seconds, "webhook-signature": `v1,${new Uint8Array(mac).toBase64()}` };
}

export const post = (body: string, headers: Record<string, string>) =>
  publicFetch("/v1/webhooks/polar", { method: "POST", body, headers: { ...headers, "Content-Type": "application/json" } });

export const envelope = (event: Recorded) => JSON.stringify({ type: event.type, timestamp: new Date().toISOString(), data: event.data });

/** Gửi như Polar gửi: ký thật, qua route thật. */
export async function deliver(event: Recorded, id?: string): Promise<void> {
  const body = envelope(event);
  const response = await post(body, await sign(body, { id }));
  expect(response.status, await response.text()).toBe(202);
}

export const ordersOf = async (shop: Shop, query = "") =>
  (await admin<BillingOrderPage>("GET", `/apps/${shop.slug}/billing/orders?userId=${shop.user.id}${query}`)).items;
export async function onlyOrder(shop: Shop): Promise<BillingOrderDetail> {
  const orders = await ordersOf(shop);
  expect(orders).toHaveLength(1);
  return orderDetail(shop, orders[0] as BillingOrder);
}
export const orderDetail = (shop: Shop, order: Pick<BillingOrder, "id">) =>
  admin<BillingOrderDetail>("GET", `/apps/${shop.slug}/billing/orders/${order.id}`);
export type { Db };
