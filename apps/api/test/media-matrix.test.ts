import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { httpProvider } from "../src/ai/media-provider.ts";
import { simulated } from "../src/ai/simulated.ts";
import { mediaAssets, mediaJobAssets, providerCalls } from "../src/db/schema/index.ts";
import { listMediaOutputs, validateMediaAssets } from "../src/services/media.ts";
import {
  completeAsset,
  HOUR,
  privateKey,
  putAssetPart,
  startAsset,
  sweepMediaFiles,
} from "../src/services/media-assets.ts";
import type { Owner } from "../src/services/media-runtime.ts";
import { processMediaJob } from "../src/services/media-worker.ts";
import fixture from "./fixtures/media.json";
import samples from "./fixtures/media-samples.json";
import { call, db, due, job, setup } from "./media-support.ts";

beforeEach(() => {
  vi.spyOn(env.AI_JOBS, "send").mockResolvedValue(undefined as never);
});
afterEach(() => vi.restoreAllMocks());

async function upload(owner: Owner, sample: "frame" | "silent" | "short" | "audio") {
  const bytes = Uint8Array.fromBase64(samples[sample]);
  const image = sample === "frame";
  const { id } = await startAsset(
    env,
    db,
    {
      ...owner,
      fileName: image ? "frame.jpg" : "source.mp4",
      mimeType: image ? "image/jpeg" : "video/mp4",
      sizeBytes: bytes.length,
    },
    async () => {},
  );
  await putAssetPart(env, db, { ...owner, id, body: new Blob([bytes]).stream(), size: bytes.length, part: 1 });
  return (await completeAsset(env, db, { ...owner, id })).assetId;
}

function mockHttp(s: Awaited<ReturnType<typeof setup>>, responses: Response[]) {
  const transport = vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error("Không có phản hồi cho lần gọi này");
    return next;
  });
  s.provider.mockImplementation((_env, context) =>
    httpProvider({ ...context, apiKey: crypto.randomUUID() }, transport),
  );
  return transport;
}

it.each([0, 1, 2])("ViLao ảnh dọc với %i ảnh đầu vào đi qua D1, R2 và quyết toán", async (count) => {
  const s = await setup();
  const files = [];
  for (let i = 0; i < count; i++) files.push({ role: "reference", assetId: await upload(s.owner, "frame") });
  const request = {
    capability: count ? "image.edit.v1" : "image.generate.v1",
    input: { prompt: "Đặt cạnh cửa sổ", aspectRatio: "2:3", assets: files, count: 2 },
  };
  const id = await s.admit(request, { provider: "vilao", model: "gpt-image-2", unit: "image", units: 2 });
  const transport = mockHttp(s, [Response.json({ data: Array(2).fill({ b64_json: samples.portrait }) })]);
  await processMediaJob(env, db, id, s.deps);
  expect(transport).toHaveBeenCalledTimes(1);
  expect((await job(id))?.status).toBe("succeeded");
  const results = await listMediaOutputs(db, { ...s.owner, jobId: id, resultUrl: env.API_ORIGIN + "/result" });
  expect(results.map((o) => [o.index, o.width, o.height])).toEqual([
    [0, 1024, 1536],
    [1, 1024, 1536],
  ]);
  expect(s.settle.mock.calls[0]?.[1].units).toBe(2);
});

it.each([
  ["generate", "text"],
  ["generate", "first"],
  ["generate", "frames"],
  ["generate", "reference"],
  ["edit", "source"],
  ["extend", "tail"],
  ["extend", "full"],
] as const)("Runway %s %s đi qua đúng thao tác, vai trò, thời lượng và kết quả", async (operation, example) => {
  const s = await setup();
  const assets = [];
  if (example === "frames" || example === "first")
    assets.push({ role: "first", assetId: await upload(s.owner, "frame") });
  if (example === "frames") assets.push({ role: "last", assetId: await upload(s.owner, "frame") });
  if (example === "reference") {
    assets.push({ role: "reference", assetId: await upload(s.owner, "frame") });
    assets.push({ role: "video_reference", assetId: await upload(s.owner, "silent") });
  }
  if (operation !== "generate")
    assets.push({ role: "source", assetId: await upload(s.owner, example === "full" ? "short" : "silent") });
  const durationMs = example === "full" ? 3000 : 5000;
  const request = {
    capability: "video." + operation + ".v1",
    input: { prompt: "Ánh sáng tự nhiên", aspectRatio: "16:9", resolution: "720p", assets, durationMs },
  };
  const id = await s.admit(request, { provider: "runway", model: "happywan" });
  const finished = { id: "task-1", status: "SUCCEEDED", output: ["https://dnznrvs05pmza.cloudfront.net/result.mp4"] };
  const transport = mockHttp(s, [
    Response.json({ id: "task-1" }),
    Response.json(finished),
    Response.json(finished),
    new Response(Uint8Array.fromBase64(samples.silent), { headers: { "content-type": "video/mp4" } }),
  ]);
  await processMediaJob(env, db, id, s.deps);
  await due(id);
  await processMediaJob(env, db, id, s.deps);
  expect(transport.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  const stored = await listMediaOutputs(db, { ...s.owner, jobId: id, resultUrl: env.API_ORIGIN + "/result" });
  expect(stored[0]).toMatchObject({ width: 1280, height: 720, durationMs: 5000, hasAudio: false });
  if (operation === "extend") {
    expect(stored[0]?.extensionMode).toBe(example);
    expect(stored[0]?.sourceDurationMs).toBe(example === "full" ? 2000 : 5000);
  }
  expect(s.settle).toHaveBeenCalledTimes(1);
});

it("khóa tệp job đang chờ và từ chối sai chủ, vai trò hoặc thiếu đồng ý gửi âm thanh", async () => {
  const s = await setup();
  const assetId = await upload(s.owner, "audio");
  const request = { capability: "video.edit.v1", input: { prompt: "Ánh sáng", assets: [{ role: "source", assetId }] } };
  await expect(s.admit(request)).rejects.toThrow();
  const selected = { ...request, input: { ...request.input, includeAudio: true } };
  await expect(
    validateMediaAssets(db, { ...s.owner, userId: crypto.randomUUID(), request: selected }),
  ).rejects.toThrow();
  await expect(s.admit({ ...request, capability: "image.edit.v1" })).rejects.toThrow();
  expect(await db.select().from(providerCalls).where(eq(providerCalls.appId, s.owner.appId))).toHaveLength(0);
  const id = await s.admit(selected, { provider: "runway", model: "happywan" });
  const binding = await db.select().from(mediaJobAssets).where(eq(mediaJobAssets.jobId, id)).get();
  expect(binding?.durationMs).toBe(5000);
  await db
    .update(mediaAssets)
    .set({ expiresAt: new Date(0) })
    .where(eq(mediaAssets.id, assetId));
  await expect(s.admit(selected, { provider: "runway", model: "happywan" })).rejects.toThrow();
  await sweepMediaFiles(env, db, new Date(Date.now() + HOUR));
  expect(await env.FILES.head(privateKey(assetId))).toBeTruthy();
  s.canSubmit.mockResolvedValue(false);
  await processMediaJob(env, db, id, s.deps);
  await sweepMediaFiles(env, db);
  expect(await env.FILES.head(privateKey(assetId))).toBeNull();
});

it("âm thanh Emotion có đúng một lần gọi, một lần quyết toán và chi phí riêng", async () => {
  const s = await setup();
  const speech = { capability: "speech.generate.v1" as const, input: { text: "xin chào", voice: "alloy" } };
  const sample = await simulated.generate(speech, AbortSignal.timeout(1000));
  const response = new Response(sample.body, { headers: { "content-type": "audio/wav" } });
  const transport = mockHttp(s, [response]);
  const id = await s.admit(speech, {
    provider: "vilao",
    model: "tts-1",
    unit: "character",
    units: 8,
    estimatedMicros: 120,
  });
  await processMediaJob(env, db, id, s.deps);
  await processMediaJob(env, db, id, s.deps);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(s.settle).toHaveBeenCalledTimes(1);
  expect(await call(id)).toMatchObject({ unit: "character", units: 8, estimatedMicros: 120, actualMicros: null });
  expect((await job(id))?.status).toBe("succeeded");
  expect(
    (await listMediaOutputs(db, { ...s.owner, jobId: id, resultUrl: env.API_ORIGIN + "/result" }))[0],
  ).toMatchObject({ kind: "audio", durationMs: 1000, hasAudio: true });
});

it("chặn kích thước sai dù ảnh phản hồi hợp lệ", async () => {
  const s = await setup();
  const id = await s.admit(fixture.request, { provider: "vilao", model: "gpt-image-2" });
  mockHttp(s, [Response.json({ data: fixture.data })]);
  await processMediaJob(env, db, id, s.deps);
  expect((await job(id))?.status).toBe("needs_review");
  expect(s.settle).not.toHaveBeenCalled();
});
