import { env } from "cloudflare:workers";
import "../src/index.ts";
import { AI_PART_BYTES, type AiAsset } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import { aiJobs, mediaAssets } from "../src/db/schema/index.ts";
import { privateKey, sweepMediaFiles } from "../src/services/media-assets.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";
import fixture from "./fixtures/media.json";
import samples from "./fixtures/media-samples.json";
import { publishFixture } from "./media-catalog.ts";

const db = createDb(env.DB);
const png = Uint8Array.fromBase64(fixture.data[0]!.b64_json);
let app: string;
let auth: string;

beforeEach(async () => {
  app = await createTestApp();
  const email = crypto.randomUUID() + "@example.com";
  auth = "Bearer " + (await signIn(email));
  await admin("POST", `/apps/${app}/licenses`, { email, plan: "pro", expiresAt: null }, 201);
  if ("snapshot" in aiJobs) await publishFixture(app);
});

function api(path: string, method = "POST", data?: object, authorization = auth, slug = app) {
  const bytes = data instanceof Uint8Array;
  const headers = {
    Authorization: authorization,
    "Content-Type": bytes ? "application/octet-stream" : "application/json",
    ...(bytes && { "Content-Length": String(data.length) }),
  };
  return publicFetch(`/v1/me/apps/${slug}/ai/uploads${path}`, {
    method,
    headers,
    body: bytes ? data : JSON.stringify(data),
  });
}
const input = { fileName: "scene.png", mimeType: "image/png", sizeBytes: png.length };

async function start(values = input) {
  const response = await api("", "POST", values);
  expect(response.status).toBe(200);
  const { id, partSize } = await response.json<{ id: string; partSize: number }>();
  expect(partSize).toBe(AI_PART_BYTES);
  return id;
}

describe("tư liệu AI riêng", () => {
  it("chặn người khác, sai ứng dụng, mã dùng cho CMS và tải công khai", async () => {
    const other = "Bearer " + (await signIn(crypto.randomUUID() + "@example.com"));
    expect((await api("", "POST", input, other)).status).toBe(403);
    const id = await start();
    for (const [path, method, data] of [
      ["/parts/1", "PUT", png],
      ["/complete", "POST"],
      ["", "DELETE"],
    ] as const) {
      expect((await api("/" + id + path, method, data, other)).status).toBe(404);
      expect((await api("/" + id + path, method, data, auth, await createTestApp())).status).toBe(404);
    }
    expect((await api("/" + id + "/complete")).status).toBe(400);
    expect((await api("/" + id + "/parts/2", "PUT", png)).status).toBe(400);
    expect((await api("/" + id + "/parts/1", "PUT", png.slice(1))).status).toBe(400);
    expect((await api("/" + id + "/parts/1", "PUT", png)).status).toBe(200);
    const result = await api("/" + id + "/complete");
    const asset = await result.json<AiAsset>();
    expect(asset).toMatchObject({ assetId: id, width: 1, height: 1, codec: "png", hasAudio: false });
    expect(asset).not.toHaveProperty("key");
    expect(await (await api("/" + id + "/complete")).json()).toEqual(asset);
    expect((await publicFetch("/files/" + id + "/scene.png")).status).toBe(404);
    const row = await db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get();
    expect(row?.metadata?.sha256).toBe(new Uint8Array(await crypto.subtle.digest("SHA-256", png)).toHex());
    await sweepMediaFiles(env, db, new Date(Date.parse(asset.expiresAt) + 1));
    expect(await env.FILES.head(privateKey(id))).toBeNull();
    expect((await api("/" + id + "/complete")).status).toBe(404);
  });

  it("chặn URL, tên tệp và định dạng giả, quá dung lượng hoặc hết hạn", async () => {
    for (const changes of [{ url: "https://example.com" }, { fileName: "../x.png" }, { sizeBytes: 10_000_000 }]) {
      expect((await api("", "POST", { ...input, ...changes })).status).toBe(400);
    }
    const id = await start();
    await api("/" + id + "/parts/1", "PUT", png.with(40, 0));
    expect((await api("/" + id + "/complete")).status).toBe(422);
    expect(await env.FILES.head(privateKey(id))).toBeNull();
    const expired = await start();
    await db
      .update(mediaAssets)
      .set({ expiresAt: new Date(0) })
      .where(eq(mediaAssets.id, expired));
    expect((await api("/" + expired + "/parts/1", "PUT", png)).status).toBe(404);
    await sweepMediaFiles(env, db);
    expect(await db.select().from(mediaAssets).where(eq(mediaAssets.id, expired)).get()).toBeUndefined();
    const cancel = await start();
    expect((await api("/" + cancel, "DELETE")).status).toBe(204);
    expect((await api("/" + cancel + "/complete")).status).toBe(404);
  });

  it.each(["frame", "audio", "silent"] as const)("đọc metadata thực %s", async (name) => {
    const bytes = Uint8Array.fromBase64(samples[name]);
    const image = name === "frame";
    const id = await start({
      fileName: image ? "shot.jpg" : "shot.mp4",
      mimeType: image ? "image/jpeg" : "video/mp4",
      sizeBytes: bytes.length,
    });
    await api("/" + id + "/parts/1", "PUT", bytes);
    const response = await api("/" + id + "/complete");
    expect(await response.json()).toMatchObject({
      codec: image ? "jpeg" : "h264",
      width: 1280,
      height: 720,
      hasAudio: name === "audio",
      durationMs: image ? null : 5000,
    });
  });

  it("từ chối MP4 bị cắt, khai sai codec, thời lượng hoặc phần hình rỗng", async () => {
    const clip = Buffer.from(samples.silent, "base64");
    const blank = Uint8Array.from(clip);
    blank.fill(0, clip.indexOf("mdat") + 4, clip.indexOf("moov") - 4);
    for (const bytes of [
      Uint8Array.from(clip.subarray(0, -5)),
      blank,
      Uint8Array.from(clip).with(clip.indexOf("avc1", clip.indexOf("stsd")), 120),
      Uint8Array.from(clip).with(clip.indexOf("mvhd") + 20, 255),
    ]) {
      const id = await start({ fileName: "clip.mp4", mimeType: "video/mp4", sizeBytes: bytes.length });
      await api("/" + id + "/parts/1", "PUT", bytes);
      expect((await api("/" + id + "/complete")).status).toBe(422);
      expect(await env.FILES.head(privateKey(id))).toBeNull();
    }
  });

  it("giới hạn đồng thời, đọc MP4 nhiều phần đến 64 MiB mà không gom 64 MiB", async () => {
    const size = 64 * 1024 * 1024;
    const values = { fileName: "test.mp4", mimeType: "video/mp4", sizeBytes: size };
    const id = await start(values);
    const statuses = await Promise.all([api("", "POST", values), api("", "POST", values)]);
    expect(statuses.map((r) => r.status).sort()).toEqual([200, 422]);
    const clip = Uint8Array.fromBase64(samples.silent);
    const part = new Uint8Array(AI_PART_BYTES);
    part.set(clip);
    new DataView(part.buffer).setUint32(clip.length, size - clip.length);
    part.set(new TextEncoder().encode("free"), clip.length + 4);
    for (let pos = 0; pos < size; pos += AI_PART_BYTES) {
      const body = part.subarray(0, Math.min(size - pos, part.length));
      const response = await api(`/${id}/parts/${pos / AI_PART_BYTES + 1}`, "PUT", body);
      expect(response.status).toBe(200);
      if (pos === 0) part.fill(0);
    }
    expect(await (await api("/" + id + "/complete")).json()).toMatchObject({ durationMs: 5000, sizeBytes: size });
  }, 30_000);
});
