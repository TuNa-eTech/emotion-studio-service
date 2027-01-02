import { AI_IMAGE_BYTES } from "@app-hub/contracts";
import { describe, expect, it, vi } from "vitest";
import { supportsMedia } from "../src/ai/media-options.ts";
import { httpProvider, type InputFile, type MediaProvider, type Receipt } from "../src/ai/media-provider.ts";
import fixture from "./fixtures/media.json";
import samples from "./fixtures/media-samples.json";

const image = (role: InputFile["role"] = "reference"): InputFile => ({
  role,
  assetId: crypto.randomUUID(),
  mimeType: "image/png",
  width: 1,
  height: 1,
  durationMs: null,
  hasAudio: false,
  codec: "png",
  sizeBytes: 68,
  expiresAt: new Date().toISOString(),
  bytes: Uint8Array.fromBase64(fixture.data[0]!.b64_json),
});
const clip = (role: "source" | "video_reference"): InputFile => {
  const bytes = Uint8Array.fromBase64(samples.silent);
  return {
    ...image(role),
    bytes,
    sizeBytes: bytes.length,
    mimeType: "video/mp4",
    durationMs: 5000,
    width: 1280,
    height: 720,
    codec: "h264",
  };
};
const refs = (files: InputFile[]) => files.map(({ assetId, role }) => ({ assetId, role }));
const request = (capability: string, options = {}, files: InputFile[] = []) => ({
  capability,
  input: { prompt: "Cửa sổ", assets: refs(files), ...options },
});
const video = request("video.generate.v1", { durationMs: 8000 });
const response = (data: unknown) => Response.json(data);
function mock(model: string, ...responses: Response[]) {
  const transport = vi.fn<typeof fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error("Đứt kết nối");
    return next;
  });
  const provider = model === "happywan" ? "runway" : "vilao";
  // Không đọc khóa môi trường và không có đường gọi mạng.
  const adapter = httpProvider(
    { model, provider, providerAccountId: crypto.randomUUID(), apiKey: crypto.randomUUID() },
    transport,
  );
  const call = (index = 0) => transport.mock.calls[index]!;
  const payload = (index = 0) => JSON.parse(String(call(index)[1]?.body));
  return { transport, adapter, call, payload };
}

describe("ViLao theo mẫu API công bố", () => {
  it("gửi ảnh dọc, kích thước, chất lượng và số lượng chính xác", async () => {
    const { adapter, payload, call } = mock("gpt-image-2", response({ data: [...fixture.data, ...fixture.data] }));
    const receipt = await adapter.submit(
      request("image.generate.v1", { aspectRatio: "2:3", quality: "High", count: 2 }),
      [],
    );
    expect(call()[0]).toBe("https://api.vilao.ai/v1/images/generations");
    expect(payload()).toMatchObject({ size: "1024x1536", quality: "high", n: 2, response_format: "b64_json" });
    expect(receipt.files?.length).toBe(2);
  });
  it.each([1, 2])("sửa với %i ảnh, giữ thứ tự và tên trường", async (count) => {
    const files = Array.from({ length: count }, () => image());
    const { adapter, call } = mock("gpt-image-2", response({ data: fixture.data }));
    await adapter.submit(request("image.edit.v1", {}, files), files);
    const form = call()[1]?.body as FormData;
    expect(call()[0]).toBe("https://api.vilao.ai/v1/images/edits");
    expect(form.getAll(count === 1 ? "image" : "image[]").map((f) => (f as File).name)).toEqual(
      files.map((_, index) => "ref-" + index + ".png"),
    );
  });
  it("không lấy URL ngoài phạm vi, chuyển hướng, dữ liệu lạ hay thiếu ảnh", async () => {
    for (const data of [
      [],
      [{}],
      [{ url: "https://example.com/image.png" }],
      [{ b64_json: "AAAA" }],
      [{ url: "https://api.vilao.ai@evil.invalid/v1/images/a.png" }],
    ]) {
      const { adapter, transport } = mock("gpt-image-2", response({ data }));
      await expect(adapter.submit(fixture.request, [])).rejects.toMatchObject({ kind: "ambiguous" });
      expect(transport).toHaveBeenCalledTimes(1);
    }
    const { adapter, call } = mock(
      "gpt-image-2",
      response({ data: [{ url: "https://api.vilao.ai/v1/images/a.png" }] }),
      Response.redirect("https://example.com/"),
    );
    await expect(adapter.submit(fixture.request, [])).rejects.toMatchObject({ kind: "ambiguous" });
    expect(call(1)[1]?.redirect).toBe("manual");
    expect(call(1)[1]?.headers).toBeUndefined();
  });
  it("không đọc quá giới hạn byte", async () => {
    const { adapter } = mock(
      "gpt-image-2",
      response({ data: [{ url: "https://api.vilao.ai/v1/images/a.png" }] }),
      new Response("x", { headers: { "content-type": "image/png", "content-length": String(AI_IMAGE_BYTES + 1) } }),
    );
    await expect(adapter.submit(fixture.request, [])).rejects.toMatchObject({ kind: "ambiguous" });
  });
  it("mất mã, timeout và HTTP lạ không được phân loại là chưa tính phí", async () => {
    for (const status of [200, 400, 408, 429, 500, 503]) {
      const { adapter, transport } = mock("sora-2", Response.json({}, { status }));
      await expect(adapter.submit(video, [])).rejects.toMatchObject({ kind: "ambiguous" });
      expect(transport).toHaveBeenCalledTimes(1);
    }
    await expect(mock("sora-2", new Response(null, { status: 402 })).adapter.submit(video, [])).rejects.toMatchObject({
      kind: "unbilled",
    });
    await expect(mock("sora-2").adapter.submit(video, [])).rejects.toMatchObject({ kind: "ambiguous" });
  });
  it("khóa tài khoản, mã và model trong đường đọc an toàn", async () => {
    const { adapter, call, payload, transport } = mock(
      "sora-2",
      ...fixture.video.map(response),
      new Response(Uint8Array.fromBase64(samples.silent), { headers: { "content-type": "video/mp4" } }),
    );
    const result = await adapter.submit(video, []);
    expect(payload()).toMatchObject({ seconds: "8", size: "1280x720", model: "sora-2" });
    expect((await adapter.poll(result.externalId!)).status).toBe("waiting");
    expect((await adapter.poll(result.externalId!)).status).toBe("complete");
    await adapter.fetch(result.externalId!);
    expect(call(1)[0]).toBe("https://api.vilao.ai/v1/videos/video_fixture?model=sora-2");
    expect(call(3)[0]).toBe("https://api.vilao.ai/v1/videos/video_fixture/content?model=sora-2");
    await expect(adapter.poll("../x")).rejects.toMatchObject({ kind: "read" });
    expect(transport).toHaveBeenCalledTimes(4);
  });
  it("lời đọc Emotion trả WAV, không chuyển khóa cá nhân hoặc tính nhạc như giọng nói", async () => {
    const { adapter, call, payload } = mock("tts-1", new Response("wav", { headers: { "content-type": "audio/wav" } }));
    const input = { text: "Mưa", voice: "alloy" };
    await adapter.submit({ capability: "speech.generate.v1", input }, []);
    expect(call()[0]).toBe("https://api.vilao.ai/v1/audio/speech");
    expect(payload()).toEqual({ voice: input.voice, input: input.text, model: "tts-1", response_format: "wav" });
    expect(
      supportsMedia({ provider: "vilao", model: "tts-1", request: { capability: "music.generate.v1", input } }),
    ).toBe(false);
  });
});

describe("Runway tách biệt, chưa mở thật", () => {
  const durationMs = 5000;
  const model = "happywan";
  it("chỉ nhận cost.credits của đúng task kết thúc, kể cả phí bằng 0", async () => {
    const id = "task";
    const { adapter } = mock(
      model,
      ...[
        { id, status: "PENDING", estimatedCost: { credits: 11 } },
        { id, status: "FAILED", cost: { credits: 0.1025 } },
        { id, status: "CANCELLED", cost: { credits: 0 } },
        { id, status: "SUCCEEDED", cost: { credits: 0.00001 } },
        { id, status: "SUCCEEDED", cost: { credits: 12.7 } },
        { id: "other", status: "SUCCEEDED", cost: { credits: 811 } },
      ].map(response),
    );
    expect(await adapter.cost!(id)).toBeNull();
    expect(await adapter.poll(id)).toMatchObject({ status: "failed", actualMicros: 1025 });
    expect(await adapter.cost!(id)).toBe(0);
    expect(await adapter.cost!(id)).toBeNull();
    expect(await adapter.cost!(id)).toBe(127000);
    await expect(adapter.cost!(id)).rejects.toMatchObject({ kind: "read" });
  });
  it("khung đầu cuối đúng vị trí, chặn thiếu, trộn vai trò và URL từ người dùng", async () => {
    const { adapter, payload, call, transport } = mock(model, response({ id: "abc" }));
    const pair = [image("first"), image("last")];
    await adapter.submit(request("video.generate.v1", { durationMs }, pair), pair);
    expect(call()[0]).toBe("https://api.dev.runwayml.com/v1/image_to_video");
    expect(payload()).toMatchObject({
      ratio: "1280:720",
      duration: 5,
      promptImage: [{ position: "first" }, { position: "last" }],
    });
    for (const files of [[image("last")], [...pair, image()], [...pair, clip("video_reference")], [image("source")]]) {
      await expect(adapter.submit(request("video.generate.v1", { durationMs }, files), files)).rejects.toMatchObject({
        kind: "unsubmitted",
      });
    }
    await expect(
      adapter.submit(request("video.generate.v1", { durationMs, url: "https://example.org" }), []),
    ).rejects.toMatchObject({ kind: "unsubmitted" });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("phân biệt video tham chiếu với chỉnh sửa hoặc nối clip", async () => {
    const { adapter, payload, call } = mock(model, ...[1, 2, 3].map((n) => response({ id: "task_" + n })));
    const files = [image(), clip("video_reference")];
    await adapter.submit(request("video.generate.v1", { durationMs }, files), files);
    expect(payload().references).toHaveLength(1);
    expect(payload().referenceVideos[0].type).toBe("video");
    expect(payload().referenceVideos[0].uri.startsWith("data:video/mp4;base64,")).toBe(true);
    expect(call()[0]).toBe("https://api.dev.runwayml.com/v1/text_to_video");
    const source = [clip("source")];
    for (const mode of ["edit", "extend"]) {
      const req = request("video." + mode + ".v1", { durationMs }, source);
      expect(supportsMedia({ provider: "vilao", model: "sora-2", request: req })).toBe(false);
      await adapter.submit(req, source);
    }
    expect(call(1)[0]).toBe("https://api.dev.runwayml.com/v1/video_to_video");
    expect(payload(1).mode).toBe("edit");
    expect(payload(1).duration).toBeUndefined();
    expect(payload(2)).toMatchObject({ mode: "extend", duration: 5, ratio: "auto_720p" });
  });
  it("đọc lại nhiệm vụ để lấy tệp, không chuyển khóa tới CDN", async () => {
    const { adapter, call } = mock(
      model,
      response({
        id: "abc",
        status: "SUCCEEDED",
        output: ["https://dnznrvs05pmza.cloudfront.net/output.mp4"],
      }),
      new Response(Uint8Array.fromBase64(samples.silent), { headers: { "content-type": "video/mp4" } }),
    );
    expect((await adapter.fetch("abc"))[0]?.mimeType).toBe("video/mp4");
    expect(call()[0]).toBe("https://api.dev.runwayml.com/v1/tasks/abc");
    expect(call(1)[1]?.headers).toBeUndefined();
  });
});

it.each(["http", "mock"])("cùng giao diện gửi, tra cứu và tải %s", async (type) => {
  const { adapter } = mock(
    "sora-2",
    ...fixture.video.map(response),
    new Response(Uint8Array.fromBase64(samples.silent), { headers: { "content-type": "video/mp4" } }),
  );
  let polls = 0;
  const externalId = "video_fixture";
  const fake: MediaProvider = {
    async submit(): Promise<Receipt> {
      return { externalId, status: "waiting" };
    },
    async poll(): Promise<Receipt> {
      return { externalId, status: ++polls === 1 ? "waiting" : "complete" };
    },
    async fetch() {
      return [{ mimeType: "video/mp4", body: new Blob([Uint8Array.fromBase64(samples.silent)]).stream() }];
    },
  };
  const client = type === "mock" ? fake : adapter;
  expect(await client.submit(video, [])).toEqual({ status: "waiting", externalId });
  expect(await client.poll(externalId)).toEqual({ status: "waiting", externalId });
  expect(await client.poll(externalId)).toEqual({ status: "complete", externalId });
  expect((await client.fetch(externalId)).map((f) => f.mimeType)).toEqual(["video/mp4"]);
});

describe("Từ chối trước khi tạo giọng đọc", () => {
  const speech = { capability: "speech.generate.v1", input: { text: "Xin chào", voice: "alloy" } };
  const message = "Please subscribe to model in the API Key: tts-1";
  const denied = (detail: string) =>
    Response.json({ error: { code: "FORBIDDEN", type: "permission_error", message: detail } }, { status: 403 });

  it("nhận diện đúng lỗi chưa đăng ký model của ViLao, không gửi lại", async () => {
    const { adapter, transport } = mock("tts-1", denied(message));
    await expect(adapter.submit(speech, [])).rejects.toMatchObject({ kind: "unbilled" });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("không suy ra phí khi thiếu bằng chứng hoặc sai model", async () => {
    for (const reply of [denied(message + "-x"), new Response(null, { status: 403 }), denied("Forbidden")]) {
      await expect(mock("tts-1", reply).adapter.submit(speech, [])).rejects.toMatchObject({ kind: "ambiguous" });
    }
  });
});
