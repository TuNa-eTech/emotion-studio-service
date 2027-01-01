import type { CheckoutSession, PortalSession } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bindLedger } from "../src/services/billing/ledger.ts";
import { polarConfig } from "../src/services/billing/providers/polar/config.ts";
import { api, buy, checkoutOf, deliver, givePro, mockPolar, newBuyer, newCheckout, offersOf, openShop, publish, replay, type Shop, connectTestLedger } from "./billing-helpers.ts";
import { PRO_PRODUCT, proOrder, TOPUP_PRODUCT, topUpOrder } from "./fixtures/polar-events.ts";
import { admin } from "./helpers.ts";

let shop: Shop;
beforeAll(async () => {
  shop = await openShop();
});
afterEach(() => {
  vi.restoreAllMocks();
});
const newKey = () => crypto.randomUUID();
const checkout = <T = CheckoutSession>(target: Shop, body: object, status = 200) => api<T>(target, "POST", "/checkouts", body, status);
const otherBuyer = async (): Promise<Shop> => ({ ...shop, ...(await newBuyer()) });

describe("checkout", () => {
  it("sends server-side prices and identity to the Polar sandbox", async () => {
    const buyer = await otherBuyer();
    const polar = mockPolar();
    const pro = await checkout(buyer, { requestKey: newKey(), kind: "pro" });
    expect(polar.calls[0]?.body).toEqual({
      products: [PRO_PRODUCT],
      external_customer_id: buyer.user.id,
      customer_email: buyer.user.email,
      currency: "usd",
      allow_discount_codes: false,
      allow_trial: false,
      metadata: { checkout_ref: pro.id },
      success_url: `${env.SITE_ORIGIN}/profile/?checkout=${pro.id}`,
    });

    await givePro(buyer);
    await checkout(buyer, { requestKey: newKey(), kind: "topup", units: 12 });
    expect(polar.calls[1]?.body).toMatchObject({ products: [TOPUP_PRODUCT], units: 12, min_units: 12, max_units: 12 });
    await checkout(buyer, { requestKey: newKey(), kind: "topup" });
    expect(polar.calls[2]?.body).toMatchObject({ units: 5, min_units: 5, max_units: 1000 });
  });

  it("rejects client-supplied prices, credits and accounts", async () => {
    const polar = mockPolar();
    for (const extra of [{ price: 1 }, { credits: 9e9 }, { userId: "x" }, { units: 5 }]) {
      await checkout(shop, { requestKey: newKey(), kind: "pro", ...extra }, 400);
    }
    expect(polar.calls).toHaveLength(0);
  });

  it("returns the same session for a repeated request, even after sales close", async () => {
    const buyer = await otherBuyer();
    await givePro(buyer);
    const polar = mockPolar();
    const body = { requestKey: newKey(), kind: "topup", units: 7 };
    const first = await checkout(buyer, body);
    expect(await checkout(buyer, body)).toEqual(first);
    await checkout(buyer, { ...body, units: 8 }, 409);
    await admin("PUT", `/apps/${shop.slug}/billing/sales`, { enabled: false, reason: "Tạm đóng" });
    try {
      expect(await checkout(buyer, body)).toEqual(first);
      await checkout(buyer, { ...body, requestKey: newKey() }, 503);
      expect((await offersOf(buyer)).enabled).toBe(false);
    } finally {
      await admin("PUT", `/apps/${shop.slug}/billing/sales`, { enabled: true, reason: "Mở lại" });
    }
    expect(polar.calls.filter(({ path }) => path === "/v1/checkouts")).toHaveLength(1);
  });

  it("creates one session for concurrent identical requests", async () => {
    const buyer = await otherBuyer();
    const polar = mockPolar();
    const body = { requestKey: newKey(), kind: "pro" };
    await Promise.allSettled([checkout(buyer, body), checkout(buyer, body), checkout(buyer, { requestKey: newKey(), kind: "pro" })]);
    expect(polar.calls).toHaveLength(1);
  });

  it("requires Pro and the configured minimum for top-ups", async () => {
    const buyer = await otherBuyer();
    const polar = mockPolar();
    const refused = await checkout<{ error: { code: string } }>(buyer, { requestKey: newKey(), kind: "topup", units: 5 }, 403);
    expect(refused.error.code).toBe("plan_required");
    await givePro(buyer);
    await checkout(buyer, { requestKey: newKey(), kind: "topup", units: 4 }, 422);
    await checkout(buyer, { requestKey: newKey(), kind: "topup", units: 1001 }, 422);
    expect(polar.calls).toHaveLength(0);
  });

  it("retries the same request after Polar failed, without keeping a dead session", async () => {
    const buyer = await otherBuyer();
    const body = { requestKey: newKey(), kind: "pro" };
    const broken = mockPolar({ "POST /v1/checkouts": () => Response.json({ detail: "buyer@secret.test" }, { status: 400 }) });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await checkout(buyer, body, 503);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret.test");
    broken.restore();
    mockPolar();
    const session = await checkout(buyer, body);
    expect((await checkoutOf(buyer, session.id)).status).toBe("open");
  });

  it("falls back to asking for the email on Polar when the domain is refused", async () => {
    const buyer = await otherBuyer();
    const polar = mockPolar({
      "POST /v1/checkouts": ({ body }) => (body["customer_email"] ? Response.json({}, { status: 422 }) : newCheckout()),
    });
    await checkout(buyer, { requestKey: newKey(), kind: "pro" });
    expect(polar.calls[1]?.body).toMatchObject({ external_customer_id: buyer.user.id });
  });

  it("refuses a checkout address outside the Polar sandbox", async () => {
    const buyer = await otherBuyer();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const url of ["https://polar.sh/checkout/x", "https://sandbox.polar.sh.evil.test/x", "http://sandbox.polar.sh/x"]) {
      const polar = mockPolar({ "POST /v1/checkouts": () => ({ ...newCheckout(), url }) });
      await checkout(buyer, { requestKey: newKey(), kind: "pro" }, 503);
      polar.restore();
    }
  });

  it("hides sessions from other users", async () => {
    const mine = await buy(await otherBuyer(), "pro");
    await api(await otherBuyer(), "GET", `/checkouts/${mine.id}`, undefined, 404);
  });

  it("limits how many sessions one user can open", async () => {
    const buyer = await otherBuyer();
    await givePro(buyer);
    mockPolar();
    for (let index = 0; index < 10; index += 1) await checkout(buyer, { requestKey: newKey(), kind: "topup" });
    await checkout(buyer, { requestKey: newKey(), kind: "topup" }, 429);
  });

  it("keeps the price and minimum of a session opened before a change", async () => {
    const own = await openShop();
    await givePro(own);
    const old = await buy(own, "topup", 5);
    mockPolar();
    await publish(own.slug, { minTopUpUsd: 7, creditsPerUsd: 100_000 });
    await checkout(own, { requestKey: newKey(), kind: "topup", units: 5 }, 422);
    await deliver(replay(own, old)(topUpOrder[1]));
    expect(await checkoutOf(own, old.id)).toEqual({ id: old.id, kind: "topup", status: "paid", credits: 1_000_000 });
  });
});

describe("portal", () => {
  it("opens only for the customer behind the caller's own order", async () => {
    const buyer = await otherBuyer();
    await api(buyer, "POST", "/portal", undefined, 404);
    const event = replay(buyer, await buy(buyer, "pro"))(proOrder[1]);
    await deliver(event);
    const polar = mockPolar({ "POST /v1/customer-sessions": () => ({ customer_portal_url: "https://sandbox.polar.sh/portal/x" }) });
    expect(await api<PortalSession>(buyer, "POST", "/portal")).toEqual({ provider: "polar", url: "https://sandbox.polar.sh/portal/x" });
    expect(polar.calls[0]?.body).toMatchObject({ customer_id: event.data["customer_id"] });
    await checkout(buyer, { requestKey: newKey(), kind: "pro" }, 409);
  });
});

describe("configuration", () => {
  it("never mixes sandbox and production", () => {
    const production = { ...env, ENVIRONMENT: "production" } as unknown as Env;
    expect(() => polarConfig(production)).toThrow();
    expect(() => polarConfig({ ...env, POLAR_ENVIRONMENT: "production" } as unknown as Env)).toThrow();
    expect(polarConfig({ ...production, POLAR_ENABLED: "0" } as unknown as Env)).toBeNull();
  });

  it("does not sell while the wallet is not connected", async () => {
    bindLedger(null);
    try {
      expect((await offersOf(shop)).enabled).toBe(false);
      await checkout(shop, { requestKey: newKey(), kind: "pro" }, 503);
    } finally {
      await connectTestLedger();
    }
  });
});
