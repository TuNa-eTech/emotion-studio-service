import { env } from "cloudflare:workers";
import {
  mediaChoices,
  modelSetup,
  providerUrl,
  suggestMapping,
  type StudioCatalog,
  type StudioModel,
  type StudioProvider,
} from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supportsMedia } from "../src/ai/media-options.ts";
import { httpProvider } from "../src/ai/media-provider.ts";
import { createDb } from "../src/db/client.ts";
import { providerAccounts } from "../src/db/schema/index.ts";
import { requireApp } from "../src/services/apps.ts";
import {
  auditHistory,
  changeConnection,
  checkConnection,
  loadCredential,
  newConnection,
} from "../src/services/connections.ts";
import { approveModel, listApprovals } from "../src/services/model-approvals.ts";
import { catalogFor, publishStudio } from "../src/services/studio-config.ts";
import { appendVersion } from "../src/services/studio-versions.ts";
import fixture from "./fixtures/media.json";
import { admin, createTestApp } from "./helpers.ts";

const db = createDb(env.DB);
const actor = "operator@example.com";
const reason = "Kiểm tra";
const baseUrl = "https://api.example.com/v1";
const context = { ...env, AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64() };
let slug: string, appId: string;

beforeEach(async () => {
  slug = await createTestApp();
  appId = (await requireApp(db, slug)).id;
});
afterEach(() => vi.restoreAllMocks());

const connect = (provider: StudioProvider, label = "Kết nối") =>
  newConnection(context, db, appId, actor, {
    provider,
    label,
    reason,
    ...(provider === "custom" && { baseUrl }),
    ...(provider !== "simulated" && { secret: crypto.randomUUID() }),
  });

it("chỉ nhận URL gốc https công khai và bỏ dấu gạch chéo cuối", () => {
  expect(providerUrl(" https://API.Example.com/v1/ ")).toBe(baseUrl);
  expect(providerUrl("https://api.example.com")).toBe("https://api.example.com");
  for (const url of [
    "http://api.example.com/v1",
    "https://user:pass@api.example.com/v1",
    "https://api.example.com@evil.com:443/v1",
    "https://api.example.com:8443/v1",
    "https://127.0.0.1/v1",
    "https://[::1]/v1",
    "https://localhost/v1",
    "https://metadata.google.internal/v1",
    "https://api.example.com/v1?key=1",
    "https://api.example.com/v1#a",
    "https://api.example.com/v1/../admin",
    "https://api.example.com/v1/images/generations",
    "api.example.com/v1",
  ])
    expect(providerUrl(url), url).toBeNull();
});

it("kết nối tự khai báo cần URL, đổi được tên, và khóa không dùng được khi URL trong D1 bị sửa", async () => {
  const path = `/apps/${slug}/ai/connections`;
  await admin("POST", path, { provider: "custom", label: "A", secret: crypto.randomUUID(), reason }, 400);
  await admin("POST", path, { provider: "vilao", label: "A", baseUrl, secret: crypto.randomUUID(), reason }, 400);
  await admin(
    "POST",
    path,
    { provider: "custom", label: "A", baseUrl: "https://localhost/v1", secret: crypto.randomUUID(), reason },
    400,
  );
  const first = await connect("custom", "Đầu");
  expect(first.baseUrl).toBe(baseUrl);
  expect((await connect("vilao", "ViLao")).baseUrl).toBe("https://api.vilao.ai/v1");
  const rename = (label: string, revision: number) =>
    changeConnection(context, db, appId, first.id, actor, { label, revision, reason });
  expect(await rename("Mới", 1)).toMatchObject({ label: "Mới", revision: 2, enabled: true });
  await expect(rename("ViLao", 2)).rejects.toMatchObject({ code: "conflict" });
  expect((await auditHistory(db, appId)).map((a) => a.action)).toContain("connection.rename");

  const account = { appId, providerAccountId: first.id, provider: "custom" };
  expect(await loadCredential(context, db, account)).toBeTruthy();
  await db.update(providerAccounts).set({ baseUrl: "https://evil.example.com/v1" }).where(eq(providerAccounts.id, first.id));
  await expect(loadCredential(context, db, account)).rejects.toMatchObject({ code: "service_paused" });
});

it("hỏi danh sách model bằng lệnh đọc và phân biệt sai khóa, không có danh sách, lỗi mạng", async () => {
  const { id } = await connect("custom");
  const http = vi.spyOn(globalThis, "fetch");
  const check = () => checkConnection(context, db, appId, id);
  http.mockResolvedValueOnce(Response.json({ data: [{ id: "b" }, { id: "a/b-1" }, { id: "b" }, { id: "sai tên" }] }));
  expect(await check()).toEqual({ status: "ok", httpStatus: 200, models: ["a/b-1", "b"] });
  const [url, init] = http.mock.calls[0]!;
  expect(url).toBe(baseUrl + "/models");
  expect(init).toMatchObject({ redirect: "manual" });
  expect(init?.method).toBeUndefined();
  for (const [status, expected] of [
    [401, "denied"],
    [404, "unlisted"],
    [302, "failed"],
    [500, "failed"],
  ] as const) {
    http.mockResolvedValueOnce(new Response(null, { status }));
    expect(await check()).toMatchObject({ status: expected, httpStatus: status });
  }
  http.mockRejectedValueOnce(new Error("Đứt kết nối"));
  expect(await check()).toEqual({ status: "failed", httpStatus: null, models: [] });
});

describe("gọi API tương thích OpenAI", () => {
  function mock(model: string, ...responses: Response[]) {
    const transport = vi.fn<typeof fetch>(async () => responses.shift()!);
    const apiKey = crypto.randomUUID();
    const adapter = httpProvider({ provider: "custom", providerAccountId: "a", model, apiKey, baseUrl }, transport);
    return { transport, adapter, body: () => JSON.parse(String(transport.mock.calls[0]![1]?.body)) };
  }
  const image = (input: object) => ({ capability: "image.generate.v1", input: { prompt: "Cửa sổ", ...input } });

  it("dùng đúng URL, model và chỉ gửi mức chất lượng mà API hiểu", async () => {
    const a = mock("studio/image-1", Response.json({ data: fixture.data }));
    await a.adapter.submit(image({ quality: "HD", aspectRatio: "16:9" }), []);
    expect(a.transport.mock.calls[0]![0]).toBe(baseUrl + "/images/generations");
    expect(a.body()).toEqual({
      model: "studio/image-1",
      prompt: "Cửa sổ",
      n: 1,
      size: "1792x1024",
      quality: "hd",
      response_format: "b64_json",
    });
    const b = mock("gpt-image-1", Response.json({ data: fixture.data }));
    await b.adapter.submit(image({ quality: "Tiết kiệm" }), []);
    expect(b.body()).not.toHaveProperty("quality");
    expect(b.body()).not.toHaveProperty("response_format");
  });

  it("tải ảnh từ máy chủ tệp công khai mà không gửi khóa, từ chối địa chỉ nội bộ", async () => {
    const bytes = Uint8Array.fromBase64(fixture.data[0]!.b64_json);
    const file = new Response(bytes, { headers: { "content-type": "image/png" } });
    const ok = mock("m", Response.json({ data: [{ url: "https://cdn.example.com/a?sig=1" }] }), file);
    expect((await ok.adapter.submit(image({}), [])).files).toHaveLength(1);
    expect(ok.transport.mock.calls[1]![1]?.headers).toBeUndefined();
    for (const url of ["http://cdn.example.com/a", "https://localhost/a", "https://10.0.0.1/a", "https://a:b@cdn.example.com/a"]) {
      const bad = mock("m", Response.json({ data: [{ url }] }));
      await expect(bad.adapter.submit(image({}), [])).rejects.toMatchObject({ kind: "ambiguous" });
      expect(bad.transport).toHaveBeenCalledTimes(1);
    }
  });

  it("không suy ra miễn phí từ mã 402 và tra video theo đường dẫn chuẩn", async () => {
    const paid = mock("m", new Response(null, { status: 402 }));
    await expect(paid.adapter.submit(image({}), [])).rejects.toMatchObject({ kind: "ambiguous" });
    const video = mock("m", Response.json({ id: "v1", status: "completed", model: "m-2026" }));
    expect(await video.adapter.poll("v1")).toMatchObject({ status: "complete" });
    expect(video.transport.mock.calls[0]![0]).toBe(baseUrl + "/videos/v1");
  });

  it("thiếu URL hợp lệ thì không gửi gì", () => {
    const base = { provider: "custom", providerAccountId: "a", model: "m", apiKey: "key-123456" };
    expect(() => httpProvider(base)).toThrow();
    expect(() => httpProvider({ ...base, baseUrl: "https://10.0.0.1/v1" })).toThrow();
  });
});

const capabilities = [
  "image.generate.v1",
  "image.edit.v1",
  "video.generate.v1",
  "video.edit.v1",
  "video.extend.v1",
  "speech.generate.v1",
  "music.generate.v1",
] as const;
const targets = [
  ["vilao", "gpt-image-2"],
  ["vilao", "sora-2"],
  ["vilao", "tts-1"],
  ["vilao", "model-khac"],
  ["runway", "happywan"],
  ["custom", "studio/any-1"],
  ["simulated", "fixture"],
] as const;

describe("cấu hình khởi đầu của CMS", () => {
  const catalogOf = (models: StudioModel[]): StudioCatalog => ({
    enabled: true,
    creditsPerUsd: 200_000,
    formula: { method: "margin", basisPoints: 2000 },
    providerRefunds: [],
    models,
  });
  async function publish(models: StudioModel[], revision = 0) {
    const settings = { scope: "catalog" as const, value: catalogOf(models) };
    const saved = await appendVersion(db, { appId, settings, actor, reason, revision, published: false });
    return publishStudio(context, db, appId, "catalog", actor, {
      revision: saved.revision,
      version: saved.draft!.id,
      reason,
    });
  }
  const complete = (providerAccountId: string, model: string, capability: StudioModel["capability"], provider: StudioProvider) => {
    const setup = modelSetup(provider, model, capability)!;
    return {
      ...setup,
      model,
      providerAccountId,
      enabled: true,
      isDefault: true,
      evidence: "",
      refundPercent: null,
      price: { ...setup.price, costMicros: 10_000 },
    };
  };

  it.each(targets)("%s %s công bố được cho mọi mục đích có trong CMS", async (provider, model) => {
    const { id } = await connect(provider);
    const usable = capabilities.filter((capability) => mediaChoices(provider, model, capability));
    expect(usable.length).toBeGreaterThan(0);
    const models = usable.map((capability) => complete(id, model, capability, provider));
    if (provider !== "simulated")
      for (const { capability, mapping } of models)
        await approveModel(context, db, appId, actor, {
          providerAccountId: id,
          model,
          capability,
          mapping,
          approved: true,
          reason,
        });
    await publish(models);
    const { items } = await catalogFor(context, db, appId, "any-user");
    expect(items.map((item) => item.capability)).toEqual(usable);
  });

  it("mọi lựa chọn CMS đưa ra đều được adapter nhận", () => {
    for (const [provider, model] of targets)
      for (const capability of capabilities) {
        const choices = mediaChoices(provider, model, capability);
        if (!choices || capability === "speech.generate.v1") continue;
        const assets = choices.roles.includes("source")
          ? [{ role: "source", assetId: crypto.randomUUID() }]
          : capability === "image.edit.v1"
            ? [{ role: "reference", assetId: crypto.randomUUID() }]
            : [];
        for (const quality of choices.qualities)
          for (const aspectRatio of choices.aspectRatios)
            for (const resolution of choices.resolutions)
              for (const durationMs of choices.durationsMs.length ? choices.durationsMs : [undefined]) {
                const input = { prompt: "Thử", quality, aspectRatio, resolution, durationMs, assets };
                expect(
                  supportsMedia({ provider, model, request: { capability, input } }),
                  JSON.stringify([provider, model, capability, input]),
                ).toBe(true);
              }
      }
  });

  it("chưa duyệt thì không công bố được và nói rõ model, thu hồi thì model biến khỏi app", async () => {
    const { id } = await connect("custom");
    const capability = "image.generate.v1" as const;
    const model = complete(id, "studio/any-1", capability, "custom");
    await expect(publish([model])).rejects.toMatchObject({
      message: "studio/any-1 (tạo ảnh, Medium): chưa được duyệt",
    });
    const approve = (approved: boolean, mapping = model.mapping) =>
      approveModel(context, db, appId, actor, {
        providerAccountId: id,
        model: model.model,
        capability,
        mapping,
        approved,
        reason,
      });
    expect(await approve(true)).toMatchObject([{ model: model.model, capability, actor }]);
    await approve(true);
    expect(await listApprovals(context, db, appId)).toHaveLength(1);
    // Đổi cách gọi là gửi yêu cầu khác, nên lần duyệt cũ không còn dùng được.
    const chat = { ...model, mapping: suggestMapping("gemini-3.0-pro-image", capability)!, aspectRatios: ["1:1"] };
    await expect(publish([chat], 1)).rejects.toMatchObject({ message: expect.stringContaining("chưa được duyệt") });
    await publish([model], 2);
    expect((await catalogFor(context, db, appId, "any-user")).items).toHaveLength(1);
    expect(await approve(false)).toEqual([]);
    expect((await catalogFor(context, db, appId, "any-user")).items).toEqual([]);
    expect((await auditHistory(db, appId)).map((a) => a.action)).toEqual(
      expect.arrayContaining(["model.approve", "model.revoke"]),
    );
  });

  it("không duyệt được kết nối của ứng dụng khác", async () => {
    const { id } = await connect("custom");
    const other = (await requireApp(db, await createTestApp())).id;
    await expect(
      approveModel(context, db, other, actor, {
        providerAccountId: id,
        model: "m",
        capability: "image.generate.v1",
        approved: true,
        reason,
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
