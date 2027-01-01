import type { BillingOffer, BillingOrderPage, BillingOverview, BillingProduct, OfferCheck, SalesReport } from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { requireApp } from "../src/services/apps.ts";
import {
  db,
  buy,
  deliver,
  givePro,
  mockPolar,
  offersOf,
  offerValues,
  onlyOrder,
  openShop,
  products,
  publish,
  replay,
  connectTestLedger,
} from "./billing-helpers.ts";
import { PRO_PRODUCT, proOrder, TOPUP_PRODUCT, topUpOrder } from "./fixtures/polar-events.ts";
import { admin, createTestApp } from "./helpers.ts";

beforeAll(connectTestLedger);
afterEach(() => {
  vi.restoreAllMocks();
});
const audit = async (action: string) =>
  (
    await env.DB.prepare("SELECT count(*) AS n FROM billing_audit WHERE action = ? AND actor = 'editor@example.com'")
      .bind(action)
      .first<{ n: number }>()
  )?.n;

describe("price versions", () => {
  it("creates the defaults once and never overwrites an edit", async () => {
    const slug = await createTestApp();
    const [draft] = await admin<BillingOffer[]>("POST", `/apps/${slug}/billing/offers/init`);
    expect(draft?.values).toMatchObject({ proPriceCents: 999, proCredits: 2_800_000, creditsPerUsd: 200_000, minTopUpUsd: 5 });
    const values = offerValues({ minTopUpUsd: 8 });
    await admin("PATCH", `/apps/${slug}/billing/offers/${draft?.id}`, { revision: 1, values, reason: "Tăng mức tối thiểu" });
    const again = await admin<BillingOffer[]>("POST", `/apps/${slug}/billing/offers/init`);
    expect(again).toMatchObject([{ revision: 2, values: { minTopUpUsd: 8 } }]);
  });

  it("refuses the second of two people editing or publishing the same draft", async () => {
    const slug = await createTestApp();
    const values = offerValues();
    const draft = await admin<BillingOffer>("POST", `/apps/${slug}/billing/offers`, { values, reason: "Bản đầu" }, 201);
    const path = `/apps/${slug}/billing/offers/${draft.id}`;
    await admin("PATCH", path, { revision: 1, values, reason: "Người thứ nhất" });
    await admin("PATCH", path, { revision: 1, values, reason: "Người thứ hai" }, 409);
    mockPolar();
    await admin("POST", `${path}/publish`, { revision: 1, reason: "Bản cũ" }, 409);
    await admin("POST", `${path}/publish`, { revision: 2, reason: "Bản mới" });
    await admin("PATCH", path, { revision: 3, values, reason: "Sửa bản đang bán" }, 409);
    await admin("POST", `/apps/${slug}/billing/offers`, { values: { ...values, minTopUpUsd: 2000 }, reason: "Ngược mức" }, 400);
  });

  it("keeps exactly one published version and can go back to an older one", async () => {
    const slug = await createTestApp();
    mockPolar();
    const first = await publish(slug);
    const second = await publish(slug, { minTopUpUsd: 7 });
    const statuses = async () =>
      (await admin<BillingOffer[]>("GET", `/apps/${slug}/billing/offers`)).map(({ version, status }) => `${version}:${status}`);
    expect(await statuses()).toEqual(["2:published", "1:retired"]);
    await admin("POST", `/apps/${slug}/billing/offers/${first.id}/publish`, { revision: first.revision, reason: "Quay lại bản cũ" }, 200);
    expect(await statuses()).toEqual(["2:retired", "1:published"]);
    expect(second.values.minTopUpUsd).toBe(7);
  });

  it("publishes only what matches Polar", async () => {
    const slug = await createTestApp();
    const cases: [string, Record<string, unknown>, string][] = [
      [PRO_PRODUCT, { organization_id: crypto.randomUUID() }, "tổ chức khác"],
      [PRO_PRODUCT, { recurring_interval: "year" }, "mỗi tháng"],
      [PRO_PRODUCT, { is_archived: true }, "lưu trữ"],
      [PRO_PRODUCT, { trial_interval: "day" }, "dùng thử"],
      [
        PRO_PRODUCT,
        { prices: [{ amount_type: "fixed", price_amount: 1099, price_currency: "usd", tax_behavior: "exclusive", is_archived: false }] },
        "1099",
      ],
      [
        PRO_PRODUCT,
        { prices: [{ amount_type: "fixed", price_amount: 999, price_currency: "usd", tax_behavior: "inclusive", is_archived: false }] },
        "Thuế",
      ],
      [TOPUP_PRODUCT, { recurring_interval: "month" }, "một lần"],
    ];
    const draft = await admin<BillingOffer>("POST", `/apps/${slug}/billing/offers`, { values: offerValues(), reason: "Đối chiếu" }, 201);
    for (const [id, change, expected] of cases) {
      const polar = mockPolar({ [`GET /v1/products/${id}`]: () => ({ ...products[id], ...change }) });
      const check = await admin<OfferCheck>("POST", `/apps/${slug}/billing/offers/${draft.id}/check`);
      expect(check.ok).toBe(false);
      expect(check.problems.map(({ message }) => message).join()).toContain(expected);
      await admin("POST", `/apps/${slug}/billing/offers/${draft.id}/publish`, { revision: 1, reason: "Cố công bố" }, 422);
      polar.restore();
    }
    mockPolar();
    const limits = await admin<BillingOffer>(
      "POST",
      `/apps/${slug}/billing/offers`,
      { values: offerValues({ maxTopUpUsd: 5000 }), reason: "Quá mức" },
      201,
    );
    expect((await admin<OfferCheck>("POST", `/apps/${slug}/billing/offers/${limits.id}/check`)).problems).toMatchObject([
      { field: "maxTopUpUsd" },
    ]);
    expect(await admin<BillingProduct[]>("GET", `/apps/${slug}/billing/providers/polar/products`)).toEqual([]);
  });
});

describe("sales switch and roles", () => {
  it("opens only when everything is ready and records who did it", async () => {
    const slug = await createTestApp();
    await admin("PUT", `/apps/${slug}/billing/sales`, { enabled: true, reason: "Mở sớm" }, 422);
    mockPolar();
    await publish(slug);
    const before = (await audit("sales.open")) ?? 0;
    const overview = await admin<BillingOverview>("PUT", `/apps/${slug}/billing/sales`, { enabled: true, reason: "Mở bán" });
    expect(overview).toMatchObject({ environment: "sandbox", selling: true, published: { version: 1 } });
    expect(await audit("sales.open")).toBe(before + 1);
    await admin("PUT", `/apps/${slug}/billing/sales`, { enabled: true }, 400);
  });

  it("asks the role check for each action", async () => {
    const slug = await createTestApp();
    const { id } = await requireApp(db, slug);
    const actor = "editor@example.com";
    const app = createAdminApp(async () => ({ email: actor }));
    const bindings: Env = { ...env, AI_ADMIN_GRANTS: JSON.stringify({ [actor]: { [id]: ["view"] } }) };
    const call = async (path: string, method = "GET", body?: object) =>
      (
        await app.fetch(
          new Request(env.API_ORIGIN + "/api/apps/" + slug + "/billing/" + path, {
            method,
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json" },
          }),
          bindings,
        )
      ).status;
    expect(await call("overview")).toBe(200);
    expect(await call("offers/init", "POST")).toBe(403);
    expect(await call("sales", "PUT", { enabled: false, reason: "Đóng" })).toBe(403);
    expect(await call("events")).toBe(403);
  });
});

describe("sales report", () => {
  it("adds up recorded orders in cents and separates known from estimated fees", async () => {
    const shop = await openShop();
    await deliver(replay(shop, await buy(shop, "pro"))(proOrder[2]));
    await givePro(shop);
    await deliver(replay(shop, await buy(shop, "topup"))(topUpOrder[1]));
    await deliver(replay(shop, await buy(shop, "topup"))(topUpOrder[3]));
    await buy(shop, "topup");

    const range = `from=${new Date(Date.now() - 3_600_000).toISOString()}&to=${new Date(Date.now() + 3_600_000).toISOString()}`;
    const report = await admin<SalesReport>("GET", `/apps/${shop.slug}/billing/sales-report?${range}`);
    const byKind = Object.fromEntries(report.rows.map((row) => [row.kind, row]));
    expect(byKind["pro"]).toMatchObject({
      orders: 1,
      firstOrders: 1,
      renewals: 0,
      netCents: 999,
      knownFeeCents: 100,
      estimatedFeeCents: 0,
      credits: 2_800_000,
    });
    expect(byKind["topup"]).toMatchObject({
      orders: 2,
      netCents: 1000,
      refundedCents: 200,
      knownFeeCents: 75,
      ordersMissingFee: 1,
      estimatedFeeCents: 83,
    });
    expect(report).toMatchObject({ customers: 1, disputedCents: 0 });
    expect(report.checkouts.toSorted((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { kind: "pro", started: 1, users: 1, paidUsers: 1 },
      { kind: "topup", started: 3, users: 1, paidUsers: 1 },
    ]);

    const first = await admin<BillingOrderPage>("GET", `/apps/${shop.slug}/billing/orders?limit=2&userId=${shop.user.id}`);
    const rest = await admin<BillingOrderPage>(
      "GET",
      `/apps/${shop.slug}/billing/orders?limit=2&userId=${shop.user.id}&cursor=${first.next}`,
    );
    expect(new Set([...first.items, ...rest.items].map(({ id }) => id)).size).toBe(3);
    expect(rest.next).toBeNull();
  });

  it("does not show one app's orders in another", async () => {
    const shop = await openShop();
    await deliver(replay(shop, await buy(shop, "pro"))(proOrder[1]));
    const { id } = await onlyOrder(shop);
    await admin("GET", `/apps/${await createTestApp()}/billing/orders/${id}`, undefined, 404);
    expect((await offersOf(shop)).enabled).toBe(true);
  });
});

it("chỉ sao chép giá chưa liên kết sang đúng tổ chức, không đổi chủ bản cũ", async () => {
  const slug = await createTestApp();
  const other = await createTestApp();
  const actor = "editor@example.com";
  const app = createAdminApp(async () => ({ email: actor }));
  const disabled: Env = { ...env, POLAR_ENABLED: "0", POLAR_ORGANIZATION_ID: "" };
  const foreign: Env = { ...env, POLAR_ORGANIZATION_ID: crypto.randomUUID() };
  const call = (bindings: Env, suffix = "", method = "GET", body?: object, target = slug) =>
    app.fetch(
      new Request(env.API_ORIGIN + "/api/apps/" + target + "/billing/offers" + suffix, {
        method,
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }),
      bindings,
    );
  const polar = mockPolar();
  const reason = "Chuẩn bị giá";
  const [draft] = (await (await call(disabled, "/init", "POST")).json()) as BillingOffer[];
  const path = "/" + draft!.id;
  const input = { values: offerValues({ minTopUpUsd: 8 }), reason };
  expect((await call(disabled, "", "POST", input)).status).toBe(422);
  expect(await (await call(env)).json()).toMatchObject([{ unbound: true }]);
  expect((await call(env, path + "/publish", "POST", { reason, revision: 1 })).status).toBe(422);
  expect((await call(env, path, "PATCH", { ...input, revision: 1 })).status).toBe(404);
  expect((await call(disabled, path, "PATCH", { ...input, revision: 1 }, other)).status).toBe(404);
  const production: Env = {
    ...disabled,
    ENVIRONMENT: "production",
    POLAR_ENVIRONMENT: "production",
    AI_ADMIN_GRANTS: JSON.stringify({ [actor]: { [(await requireApp(db, slug)).id]: ["view"] } }),
  };
  expect(await (await call(production)).json()).toEqual([]);
  const copy = (await (await call(env, "", "POST", input)).json()) as BillingOffer;
  expect(copy).toMatchObject({ unbound: false, version: 2, values: input.values });
  expect((await call(foreign, "/" + copy.id, "PATCH", { ...input, revision: 1 })).status).toBe(404);
  expect(await (await call(foreign)).json()).toMatchObject([{ id: draft!.id }]);
  expect((await call(foreign, "/" + copy.id + "/publish", "POST", { reason, revision: 1 })).status).toBe(404);
  expect((await call(foreign, "/" + copy.id + "/check", "POST")).status).toBe(404);
  expect(polar.calls).toHaveLength(0);
  expect(await (await call(env, "/" + copy.id + "/check", "POST")).json()).toMatchObject({ ok: true });
  expect((await call(env, "/" + copy.id + "/publish", "POST", { reason, revision: 1 })).status).toBe(200);
  expect(await (await call(disabled)).json()).toMatchObject([{ id: draft!.id, unbound: true, revision: 1 }]);
  const hidden = await createTestApp();
  expect((await call(env, "", "POST", input, hidden)).status).toBe(201);
  expect(await (await call(disabled, "/init", "POST", undefined, hidden)).json()).toMatchObject([
    { version: 2, unbound: true },
  ]);
  expect(await admin<BillingOverview>("GET", "/apps/" + slug + "/billing/overview")).toMatchObject({
    selling: false,
    salesEnabled: false,
  });
});
