import { env } from "cloudflare:workers";
import {
  callStyles,
  fitOptions,
  guessKind,
  mappingKey,
  mediaChoices,
  type ModelMapping,
  modelSetup,
  StudioCatalog,
  type StudioModel,
  suggestMapping,
  TrialResult,
  vndToMicros,
} from "@app-hub/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatImages } from "../src/ai/chat-images.ts";
import { supportsMedia } from "../src/ai/media-options.ts";
import { httpProvider } from "../src/ai/media-provider.ts";
import { outline } from "../src/ai/trial-probe.ts";
import { createDb } from "../src/db/client.ts";
import { requireApp } from "../src/services/apps.ts";
import { auditHistory, newConnection } from "../src/services/connections.ts";
import { type MediaInfo, verify } from "../src/services/media-delivery.ts";
import { checkTrial, runTrial, sweepTrials, trialFile } from "../src/services/model-trials.ts";
import fixture from "./fixtures/media.json";
import { admin, createTestApp } from "./helpers.ts";

const chat: ModelMapping = { style: "chat_image", size: "ratio", sendQuality: false, fixedDuration: false };
const images: ModelMapping = { style: "images", size: "pixels", sendQuality: true, fixedDuration: false };
const videos: ModelMapping = { style: "videos", size: "pixels", sendQuality: false, fixedDuration: false };
const png = fixture.data[0]!.b64_json;
const picture = (input: object = {}) => ({ capability: "image.generate.v1", input: { prompt: "Cửa sổ", ...input } });
const movie = (input: object = {}) => ({
  capability: "video.generate.v1",
  input: { prompt: "Sóng biển", aspectRatio: "16:9", durationMs: 20_000, ...input },
});

function mock(mapping: ModelMapping | undefined, model: string, ...responses: Response[]) {
  const transport = vi.fn<typeof fetch>(async () => responses.shift()!);
  const adapter = httpProvider(
    { provider: "vilao", providerAccountId: "a", model, apiKey: crypto.randomUUID(), mapping },
    transport,
  );
  return { transport, adapter, body: () => JSON.parse(String(transport.mock.calls[0]![1]?.body)) };
}
const reply = (message: object) => Response.json({ choices: [{ message }] });

describe("gọi model theo mapping", () => {
  it("gửi ảnh qua chat với tỷ lệ, không gửi chất lượng", async () => {
    const a = mock(chat, "gemini-3.0-pro-image", reply({ content: `![ảnh](data:image/png;base64,${png})` }));
    const receipt = await a.adapter.submit(picture({ quality: "High", aspectRatio: "9:16" }), []);
    expect(receipt).toMatchObject({ status: "complete", files: [{ mimeType: "image/png" }] });
    expect(a.transport.mock.calls[0]![0]).toBe("https://api.vilao.ai/v1/chat/completions");
    expect(a.body()).toEqual({
      model: "gemini-3.0-pro-image",
      messages: [{ role: "user", content: "Cửa sổ" }],
      stream: false,
      size: "9:16",
    });
  });

  it("sửa ảnh qua chat gửi kèm ảnh nguồn", async () => {
    const a = mock(chat, "m", reply({ images: [{ image_url: { url: `data:image/png;base64,${png}` } }] }));
    const bytes = Uint8Array.fromBase64(png);
    const assetId = crypto.randomUUID();
    const request = {
      capability: "image.edit.v1",
      input: { prompt: "Đổi nền", assets: [{ role: "reference", assetId }] },
    };
    const file = { assetId, role: "reference", mimeType: "image/png", sizeBytes: bytes.length, bytes } as never;
    await a.adapter.submit(request, [file]);
    expect(a.body().messages[0].content).toEqual([
      { type: "text", text: "Đổi nền" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } },
    ]);
  });

  it("tìm ảnh ở mọi chỗ người bán hay đặt, và báo khi không có ảnh", () => {
    const url = "https://cdn.example.com/a.png";
    const messages: object[] = [
      { content: `Đây là ảnh:\n![x](${url})\nXem thêm https://example.com/help` },
      { content: url },
      { content: [{ type: "text", text: "Xong" }, { type: "image_url", image_url: { url } }] },
      { content: null, images: [{ type: "image_url", image_url: { url } }] },
    ];
    for (const message of messages) expect(chatImages({ choices: [{ message }] }, 1)).toEqual([{ url }]);
    expect(chatImages({ data: [{ b64_json: png }] }, 1)).toEqual([{ base64: png }]);
    expect(chatImages({ choices: [{ message: { content: [{ inline_data: { data: png } }] } }] }, 1)).toEqual([
      { base64: png },
    ]);
    for (const body of [{}, { choices: [] }, { choices: [{ message: { content: "Không vẽ được" } }] }])
      expect(() => chatImages(body, 1)).toThrow();
  });

  it("chỉ tải ảnh từ máy chủ công khai và không gửi khóa theo", async () => {
    const file = new Response(Uint8Array.fromBase64(png), { headers: { "content-type": "image/png" } });
    const ok = mock(chat, "m", reply({ content: "https://cdn.example.com/a.png" }), file);
    await ok.adapter.submit(picture(), []);
    expect(ok.transport.mock.calls[1]![1]?.headers).toBeUndefined();
    const bad = mock(chat, "m", reply({ content: "https://10.0.0.1/a.png" }));
    await expect(bad.adapter.submit(picture(), [])).rejects.toMatchObject({ kind: "ambiguous" });
    expect(bad.transport).toHaveBeenCalledTimes(1);
  });

  it("model có thời lượng cố định thì không gửi số giây, và nhận tên model khác trong trả lời", async () => {
    const done = () => Response.json({ id: "v1", status: "queued", model: "ten-khac" });
    const fixed = mock({ ...videos, fixedDuration: true, size: "none" }, "muse-video", done());
    expect(await fixed.adapter.submit(movie({ aspectRatio: undefined }), [])).toMatchObject({
      status: "waiting",
      externalId: "v1",
    });
    expect(fixed.body()).toEqual({ model: "muse-video", prompt: "Sóng biển" });
    const free = mock(videos, "muse-video", done());
    await free.adapter.submit(movie(), []);
    expect(free.body()).toMatchObject({ seconds: "20", size: "1280x720" });
  });

  it("model ViLao trong tài liệu giữ cách gọi cũ khi không chọn mapping", async () => {
    const a = mock(undefined, "gpt-image-2", Response.json({ data: fixture.data }));
    await a.adapter.submit(picture({ quality: "High", aspectRatio: "2:3" }), []);
    expect(a.body()).toMatchObject({ size: "1024x1536", quality: "high", n: 1 });
    expect(supportsMedia({ provider: "vilao", model: "gpt-image-2", request: picture({ quality: "Tiết kiệm" }) })).toBe(false);
  });

  it("không gửi khi lựa chọn không hợp với cách gọi", () => {
    const target = { provider: "vilao", model: "m" };
    const can = (mapping: ModelMapping, request: object) => supportsMedia({ ...target, mapping, request } as never);
    expect(can(chat, picture({ resolution: "1K" }))).toBe(false);
    expect(can(chat, picture({ count: 2 }))).toBe(false);
    expect(can({ ...chat, size: "none" }, picture({ aspectRatio: "1:1" }))).toBe(false);
    expect(can(chat, movie())).toBe(false);
    expect(can(images, picture({ aspectRatio: "4:5" }))).toBe(false);
  });
});

it("mọi lựa chọn CMS đưa ra cho từng cách gọi đều được adapter nhận", () => {
  for (const capability of ["image.generate.v1", "image.edit.v1", "video.generate.v1"] as const)
    for (const style of callStyles(capability))
      for (const size of ["pixels", "ratio", "none"] as const) {
        const mapping = { ...images, style, size };
        const c = mediaChoices("vilao", "m", capability, mapping)!;
        const assets = capability === "image.edit.v1" ? [{ role: "reference", assetId: crypto.randomUUID() }] : [];
        for (const aspectRatio of c.aspectRatios.length ? c.aspectRatios : [undefined])
          for (const resolution of c.resolutions.length ? c.resolutions : [undefined])
            for (const durationMs of c.durationsMs.length ? c.durationsMs : [undefined]) {
              const input = { prompt: "Thử", aspectRatio, resolution, durationMs, assets, count: c.maxCount };
              const label = JSON.stringify([capability, mapping, input]);
              expect(supportsMedia({ provider: "vilao", model: "m", mapping, request: { capability, input } }), label).toBe(true);
            }
      }
});

it("kiểm tra tệp theo đúng những gì đã gửi", () => {
  const info = (width: number, height: number, durationMs = 20_000) =>
    ({ width, height, durationMs, codec: "h264", hasAudio: true }) as MediaInfo;
  const check = (mapping: ModelMapping, metadata: MediaInfo) =>
    verify({ provider: "vilao", model: "m", mapping, request: movie() }, metadata, null);
  expect(() => check(videos, info(1280, 704))).toThrow();
  expect(check({ ...videos, size: "ratio" }, info(1280, 704))).toBeNull();
  expect(() => check({ ...videos, size: "ratio" }, info(704, 1280))).toThrow();
  expect(() => check(videos, info(1280, 720, 30_000))).toThrow();
  expect(check({ ...videos, fixedDuration: true }, info(1280, 720, 30_000))).toBeNull();
});

it("gợi ý theo tên và bỏ lựa chọn không còn gửi được khi đổi cách gọi", () => {
  expect(
    ["gemini-3.0-pro-image", "text_image-to-video", "muse-video", "text", "claude-sonnet-5-6", "tts-1", "abc"].map(guessKind),
  ).toEqual(["image", "video", "video", "other", "other", "speech", null]);
  expect(suggestMapping("gemini-3.0-pro-image", "image.generate.v1")).toEqual(chat);
  expect(suggestMapping("gpt-image-2.5-flare", "image.generate.v1")).toEqual(images);
  const setup = modelSetup("vilao", "gpt-image-2.5-flare", "image.generate.v1")!;
  expect(setup.price).toMatchObject({ unit: "request", per: 1 });
  const m = { ...setup, model: "gpt-image-2.5-flare", resolutions: ["1K"], maxCount: 2 } as StudioModel;
  expect(fitOptions("vilao", m, chat)).toMatchObject({ resolutions: [], maxCount: 1 });
  expect(new Set([chat, images, videos, null].map(mappingKey)).size).toBe(4);
});

it("giá VND phải khớp tỷ giá đã nhập", () => {
  const setup = modelSetup("vilao", "m", "image.generate.v1")!;
  const parse = (costMicros: number, vndPerUsd?: number) =>
    StudioCatalog.safeParse({
      enabled: true,
      creditsPerUsd: 200_000,
      formula: { method: "margin", basisPoints: 2000 },
      providerRefunds: [],
      vndPerUsd,
      models: [
        {
          ...setup,
          model: "m",
          providerAccountId: crypto.randomUUID(),
          enabled: true,
          isDefault: true,
          evidence: "",
          refundPercent: null,
          price: { ...setup.price, costMicros, costVnd: 450 },
        },
      ],
    }).success;
  const micros = vndToMicros(450, 26_000);
  expect(micros).toBe(17_308);
  expect(parse(micros, 26_000)).toBe(true);
  expect(parse(micros - 1, 26_000)).toBe(false);
  expect(parse(micros)).toBe(false);
});

describe("chạy thử", () => {
  const db = createDb(env.DB);
  const actor = "operator@example.com";
  const reason = "Kiểm tra";
  const context = { ...env, AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64() };
  const secret = "sk-" + crypto.randomUUID();
  let slug: string, appId: string, providerAccountId: string;
  beforeEach(async () => {
    slug = await createTestApp();
    appId = (await requireApp(db, slug)).id;
    const input = { provider: "vilao", label: "ViLao", secret, reason } as const;
    providerAccountId = (await newConnection(context, db, appId, actor, input)).id;
  });
  afterEach(() => vi.restoreAllMocks());
  const run = (mapping: ModelMapping, request: object) =>
    runTrial(context, db, appId, actor, { providerAccountId, model: "m", mapping, request, reason } as never);

  it("gọi một lần, ghi nhật ký, trả tệp xem được và dọn sau một ngày", async () => {
    const http = vi.spyOn(globalThis, "fetch");
    http.mockResolvedValueOnce(reply({ content: `data:image/png;base64,${png}` }));
    const result = TrialResult.parse(await run(chat, picture({ aspectRatio: "1:1" })));
    expect(result).toMatchObject({ status: "passed", httpStatus: 200, problem: null, files: [{ mimeType: "image/png" }] });
    expect(http).toHaveBeenCalledTimes(1);
    expect(result.response).not.toContain(png);
    expect((await trialFile(context, appId, result.id, 0)).headers.get("content-type")).toBe("image/png");
    const other = (await requireApp(db, await createTestApp())).id;
    await expect(trialFile(context, other, result.id, 0)).rejects.toMatchObject({ code: "not_found" });
    expect((await auditHistory(db, appId))[0]).toMatchObject({ action: "model.trial", actor });
    await sweepTrials(context);
    await trialFile(context, appId, result.id, 0);
    await sweepTrials(context, Date.now() + 25 * 3_600_000);
    await expect(trialFile(context, appId, result.id, 0)).rejects.toMatchObject({ code: "not_found" });
  });

  it("lỗi của nhà cung cấp được giải thích và không lộ khóa", async () => {
    const http = vi.spyOn(globalThis, "fetch");
    http.mockResolvedValueOnce(Response.json({ error: { message: "bad key " + secret } }, { status: 403 }));
    const denied = await run(images, picture());
    expect(denied).toMatchObject({ status: "failed", httpStatus: 403, problem: expect.stringContaining("chưa đăng ký") });
    expect(JSON.stringify(denied)).not.toContain(secret);
    http.mockResolvedValueOnce(reply({ content: "Xin lỗi, tôi không vẽ được" }));
    expect(await run(chat, picture())).toMatchObject({
      status: "failed",
      problem: expect.stringContaining("không lấy được tệp"),
      response: expect.stringContaining("không vẽ được"),
    });
    http.mockRejectedValueOnce(new Error("Đứt kết nối"));
    expect(await run(images, picture())).toMatchObject({ httpStatus: null, problem: expect.stringContaining("tính phí") });
  });

  it("lựa chọn không hợp thì chặn trước khi gửi", async () => {
    const http = vi.spyOn(globalThis, "fetch");
    await expect(run(chat, picture({ resolution: "1K" }))).rejects.toMatchObject({ code: "unsupported_options" });
    await expect(run(images, picture({ count: 2 }))).rejects.toMatchObject({ code: "bad_request" });
    expect(http).not.toHaveBeenCalled();
    expect((await auditHistory(db, appId)).map((a) => a.action)).not.toContain("model.trial");
  });

  it("video trả mã để tra lại mà không tạo lần hai, lỗi tra cứu vẫn giữ mã", async () => {
    const http = vi.spyOn(globalThis, "fetch");
    http.mockResolvedValueOnce(Response.json({ id: "v1", status: "queued" }));
    const request = movie();
    const sent = await run(videos, request);
    expect(sent).toMatchObject({ status: "waiting", externalId: "v1" });
    const again = () =>
      checkTrial(context, db, appId, sent.id, {
        providerAccountId,
        model: "m",
        mapping: videos,
        request,
        externalId: "v1",
      } as never);
    http.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await again()).toMatchObject({ status: "failed", externalId: "v1" });
    http.mockResolvedValueOnce(Response.json({ id: "v1", status: "in_progress" }));
    expect(await again()).toMatchObject({ status: "waiting", externalId: "v1" });
    const spend = await env.DB.prepare("select id,externalId,status from trial_spend where appId=? and id=?")
      .bind(appId, sent.id)
      .all();
    expect(spend.results).toEqual([{ id: sent.id, externalId: "v1", status: "waiting" }]);
    expect(http.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("route kiểm tra dữ liệu và chạy được với kết nối mô phỏng", async () => {
    const connection = { provider: "simulated", label: "Mô phỏng", reason } as const;
    const { id } = await newConnection(context, db, appId, actor, connection);
    const path = `/apps/${slug}/ai/trials`;
    const body = { providerAccountId: id, model: "fixture", request: picture({ aspectRatio: "1:1" }), reason };
    const { reason: _, ...missing } = body;
    await admin("POST", path, missing, 400);
    const result = await admin<{ id: string }>("POST", path, body, 200);
    expect(result).toMatchObject({ status: "passed", files: [{ width: 1, height: 1 }] });
    const spend = await env.DB.prepare("select actualMicros,status from trial_spend where appId=? and id=?")
      .bind(appId, result.id)
      .first();
    expect(spend).toEqual({ actualMicros: 0, status: "passed" });
  });

  it("tóm tắt phản hồi che khóa, cắt chuỗi dài và bỏ chữ ký của liên kết", () => {
    const text = outline(JSON.stringify({ a: "x".repeat(500), url: "https://cdn.example.com/a?sig=bimat", key: secret }), secret);
    expect(text).toContain("500 ký tự");
    expect(text).not.toMatch(/bimat|sk-/);
  });
});
