import { env } from "cloudflare:workers";
import { type Connection, type PricePreview, type StudioCatalog, type StudioVersion } from "@app-hub/contracts";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { billableUnits, refundFor } from "../src/ai/pricing.ts";
import { createDb } from "../src/db/client.ts";
import { providerAccounts, secretVersions } from "../src/db/schema/index.ts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { requireApp } from "../src/services/apps.ts";
import {
  newConnection,
  changeConnection,
  listConnections,
  testConnection,
  auditHistory,
} from "../src/services/connections.ts";
import { media } from "../src/services/media-port.ts";
import { canSubmit, loadCredential } from "../src/services/studio-config.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";

const db = createDb(env.DB),
  reason = "Kiểm tra",
  actor = "operator@example.com";
let slug: string, appId: string, base: string, catalog: StudioCatalog;
type State = { revision: number; draft: StudioVersion; published: StudioVersion };

beforeEach(async () => {
  slug = await createTestApp();
  base = "/apps/" + slug + "/ai";
  appId = (await requireApp(db, slug)).id;
  const connection = await admin<Connection>(
    "POST",
    base + "/connections",
    { provider: "simulated", label: "Test", reason },
    201,
  );
  catalog = {
    enabled: true,
    creditsPerUsd: 200000,
    formula: { method: "margin", basisPoints: 2000 },
    providerRefunds: [],
    models: [
      {
        capability: "image.generate.v1",
        quality: "High",
        isDefault: true,
        aspectRatios: [],
        resolutions: [],
        durationsMs: [],
        maxReferences: 0,
        roles: [],
        maxCount: 1,
        allowAudio: false,
        enabled: true,
        providerAccountId: connection.id,
        evidence: "Thử nội bộ",
        model: "fixture",
        refundPercent: null,
        price: { unit: "image", per: 1, costMicros: 400000, manualCredits: null, formula: null },
      },
    ],
  };
});
afterEach(() => vi.restoreAllMocks());

it("xem trước tính chính xác theo tỷ lệ, đơn vị, giá ưu tiên và ngoại lệ hoàn", async () => {
  const calculate = (units = 1) => admin<PricePreview>("POST", base + "/preview-price", { catalog, index: 0, units });
  const m = catalog.models[0]!;
  expect(await calculate()).toMatchObject({
    credits: 100000,
    suggestedCredits: 100000,
    profitMicros: 100000,
    estimatedMicros: 400000,
    priceSource: "default",
    refundSource: "default",
    refundPercent: 100,
  });
  m.price.formula = { method: "markup", basisPoints: 2000 };
  expect(await calculate()).toMatchObject({ credits: 96000, priceSource: "model" });
  m.price.manualCredits = 800;
  expect(await calculate(2)).toMatchObject({ credits: 1600, suggestedCredits: 192000, priceSource: "manual" });
  m.price.costMicros = null;
  m.price.manualCredits = 320000;
  catalog.providerRefunds = [{ providerAccountId: m.providerAccountId, percent: 75 }];
  expect(await calculate()).toMatchObject({
    credits: 320000,
    suggestedCredits: null,
    profitMicros: null,
    estimatedMicros: null,
    refundPercent: 75,
    riskCredits: 80000,
    refundCredits: 240000,
    refundSource: "provider",
  });
  m.refundPercent = 0;
  expect(await calculate()).toMatchObject({ refundPercent: 0, riskCredits: 320000, refundSource: "model" });
  m.price.formula = { method: "margin", basisPoints: 10000 };
  await admin("POST", base + "/preview-price", { catalog, index: 0, units: 1 }, 400);
  m.price.formula = null;
  m.price.manualCredits = Number.MAX_SAFE_INTEGER;
  await admin("POST", base + "/preview-price", { catalog, index: 0, units: 2 }, 422);
  expect(refundFor(101, 75)).toBe(76);
  const source = { role: "source" as const, mimeType: "video/mp4" as const, sizeBytes: 10000, durationMs: 10000 };
  const extend = { capability: "video.extend.v1" as const, input: { prompt: "Thêm cảnh", durationMs: 3000 } };
  expect(billableUnits(extend, "input_ms", [source])).toBe(10000);
  expect(billableUnits(extend, "extension_ms", [source])).toBe(3000);
});

it("xung đột người sửa, kiểm tra tương thích, một mặc định, quay lại và lọc danh mục", async () => {
  const headers = { Authorization: "Bearer " + (await signIn(crypto.randomUUID() + "@example.com")) };
  const get = async () => (await publicFetch("/v1/me/apps/" + slug + "/ai/catalog", { headers })).json();
  const p = base + "/settings/catalog";
  const save = (revision: number, status = 200) =>
    admin<State>("PUT", p, { settings: { scope: "catalog", value: catalog }, revision, reason }, status);
  const publish = (state: State, status = 200) =>
    admin<State>("POST", p + "/publish", { revision: state.revision, version: state.draft.id, reason }, status);
  const initial = await save(0);
  await save(0, 409);
  expect(await get()).toEqual({ items: [] });
  vi.spyOn(media, "supportsMedia").mockReturnValue(false);
  await publish(initial, 422);
  vi.mocked(media.supportsMedia).mockReturnValue(true);
  const first = await publish(initial);
  expect(await get()).toEqual({
    items: [
      {
        capability: "image.generate.v1",
        quality: "High",
        isDefault: true,
        aspectRatios: [],
        resolutions: [],
        durationsMs: [],
        maxReferences: 0,
        roles: [],
        maxCount: 1,
        allowAudio: false,
      },
    ],
  });
  const model = catalog.models[0]!;
  const check = () =>
    canSubmit(env, db, {
      appId,
      providerAccountId: model.providerAccountId,
      provider: "simulated",
      model: model.model,
      capability: model.capability,
    });
  expect(await check()).toBe(true);
  model.price.manualCredits = 1000;
  model.isDefault = false;
  const missing = await save(first.revision);
  await publish(missing, 422);
  model.isDefault = true;
  catalog.models.push({ ...model, quality: "Low" });
  const duplicate = await save(missing.revision);
  await publish(duplicate, 422);
  catalog.enabled = false;
  const stopped = await publish(await save(duplicate.revision));
  expect(await check()).toBe(false);
  expect(await get()).toEqual({ items: [] });
  const rollback = await admin<State>("POST", p + "/publish", {
    revision: stopped.revision,
    version: first.published.id,
    reason,
  });
  expect(rollback.published.settings).toEqual(first.published.settings);
  expect(await check()).toBe(true);
  await admin("PATCH", base + "/connections/" + model.providerAccountId, { revision: 1, enabled: false, reason });
  expect(await get()).toEqual({ items: [] });
  expect(await check()).toBe(false);
  const versions = await admin<StudioVersion[]>("GET", p + "/history");
  expect(versions.map((v) => v.revision)).toEqual([7, 6, 5, 4, 3, 2, 1]);
});

it("phân quyền theo ứng dụng tại API quản trị, mặc định khóa khi thiếu cấu hình máy chủ", async () => {
  const api = createAdminApp(async () => ({ email: actor }));
  const grants = JSON.stringify({ [actor]: { [appId]: ["view"] } });
  const call = (url: string, body?: object, policy = grants) =>
    api.fetch(
      new Request("https://example.org/api" + url, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers: { "Content-Type": "application/json" },
      }),
      { ...env, AI_ADMIN_GRANTS: policy, ENVIRONMENT: "staging" },
    );
  expect((await call(base + "/connections")).status).toBe(200);
  expect((await call(base + "/connections", undefined, "")).status).toBe(403);
  expect((await call(base + "/connections", { provider: "simulated", label: "A", reason })).status).toBe(403);
  expect(
    (
      await call("/apps/" + slug + "/credits/grants", {
        requestKey: crypto.randomUUID(),
        email: actor,
        amount: 100,
        note: "",
      })
    ).status,
  ).toBe(403);
  expect((await call(base + "/wallets/migrate", { apply: true, reason })).status).toBe(403);
  const target = { providerAccountId: catalog.models[0]!.providerAccountId, model: "m", capability: "image.generate.v1" };
  expect((await call(base + "/approvals")).status).toBe(200);
  for (const roles of [["view"], ["view", "edit", "secrets"]]) {
    const policy = JSON.stringify({ [actor]: { [appId]: roles } });
    expect((await call(base + "/approvals", { ...target, approved: true, reason }, policy)).status).toBe(403);
  }
  expect((await call(base + "/connections/" + target.providerAccountId + "/models", {})).status).toBe(403);
  expect((await call("/apps/" + (await createTestApp()) + "/ai/connections")).status).toBe(403);
});

it("bản mã gắn với môi trường và kết nối, luân chuyển không lộ khóa hoặc gọi mạng", async () => {
  const context = { ...env, AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64() };
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  const calls = vi.spyOn(globalThis, "fetch");
  const request = { provider: "vilao" as const, label: "Ảnh", reason, secret: a };
  const first = await newConnection(context, db, appId, actor, request);
  const getVersion = async () =>
    await db.select().from(secretVersions).where(eq(secretVersions.providerAccountId, first.id));
  const original = (await getVersion())[0]!;
  const account = { appId, providerAccountId: first.id, provider: first.provider, credentialVersion: original.id };
  expect((await loadCredential(context, db, account)) === a).toBe(true);
  expect((await testConnection(context, db, appId, first.id)).verification).toBe("unverified");
  await expect(loadCredential({ ...context, ENVIRONMENT: "production" }, db, account)).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(loadCredential(context, db, { ...account, provider: "runway" })).rejects.toMatchObject({
    code: "service_paused",
  });
  const next = await changeConnection(context, db, appId, first.id, actor, { secret: b, reason, revision: 1 });
  await expect(
    changeConnection(context, db, appId, first.id, actor, { secret: a, reason, revision: 1 }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect((await loadCredential(context, db, account)) === b).toBe(true);
  const publicData = JSON.stringify([
    first,
    next,
    await getVersion(),
    await listConnections(context, db, appId),
    await auditHistory(db, appId),
    logs.mock.calls,
  ]);
  expect(publicData.includes(a) || publicData.includes(b)).toBe(false);
  expect(calls).not.toHaveBeenCalled();
  await db
    .update(secretVersions)
    .set({ iv: original.iv, ciphertext: original.ciphertext })
    .where(
      and(
        eq(secretVersions.providerAccountId, first.id),
        eq(
          secretVersions.id,
          (await db.select().from(providerAccounts).where(eq(providerAccounts.id, first.id)).get())!.secretVersion!,
        ),
      ),
    );
  await expect(loadCredential(context, db, account)).rejects.toMatchObject({ code: "service_paused" });
});
