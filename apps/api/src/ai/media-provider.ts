import { AI_IMAGE_BYTES, providerInfo, providerUrl, sentQualities } from "@app-hub/contracts";
import { json, record, type Json } from "./bounded-json.ts";
import { byteLimit, InvalidMedia } from "./media-metadata.ts";
import {
  checkAssets,
  imageDimensions,
  isGeneric,
  parseMedia,
  supportsMedia,
  videoDimensions,
  type MediaRequest,
  type VerifiedAsset,
} from "./media-options.ts";

export type InputFile = VerifiedAsset & { bytes: Uint8Array<ArrayBuffer> };
export type Delivery = { mimeType: string; body: ReadableStream<Uint8Array> };
export type Receipt = {
  status: "waiting" | "complete" | "failed";
  externalId?: string;
  files?: Delivery[];
  actualMicros?: number;
  billed?: boolean;
};

export interface MediaProvider {
  submit(request: MediaRequest, files: InputFile[]): Promise<Receipt>;
  poll(externalId: string): Promise<Receipt>;
  fetch(externalId: string): Promise<Delivery[]>;
  /** Chỉ triển khai khi có chứng từ đối chiếu được theo tài khoản và mã gọi. */
  cost?(externalId: string): Promise<number | null>;
}

export type ProviderContext = {
  provider: string;
  providerAccountId: string;
  model: string;
  apiKey: string;
  /** Địa chỉ đã lưu của kết nối `custom`. */
  baseUrl?: string | null;
};

export class ProviderFault extends Error {
  constructor(
    readonly kind: "unsubmitted" | "unbilled" | "ambiguous" | "read",
    readonly externalId?: string,
  ) {
    super("Không thể xử lý yêu cầu AI");
  }
}

export function validExternalId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,180}$/.test(id);
}

function delivery(response: Response, expected: string[]) {
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (
    !response.ok ||
    !response.body ||
    !mimeType ||
    !expected.includes(mimeType) ||
    Number(response.headers.get("content-length")) > byteLimit(mimeType)
  )
    throw new InvalidMedia();
  return { mimeType, body: response.body };
}

function embedded(value: string): Delivery {
  if (value.length > Math.ceil(AI_IMAGE_BYTES / 3) * 4) throw new InvalidMedia();
  const bytes = Uint8Array.fromBase64(value, { lastChunkHandling: "strict" });
  if (bytes.length > AI_IMAGE_BYTES || (bytes[0] !== 137 && bytes[0] !== 255)) throw new InvalidMedia();
  return { mimeType: bytes[0] === 137 ? "image/png" : "image/jpeg", body: new Blob([bytes]).stream() };
}

const VILAO = "https://api.vilao.ai";
const RUNWAY_OUTPUT = "https://dnznrvs05pmza.cloudfront.net";
const MAX_JSON = 12 * 1024 * 1024;

// Runway Dev công bố 0,01 USD/credit trước thuế. Chỉ nhận cost của task
// kết thúc, không dùng estimatedCost. Không làm tròn số liệu thiếu độ chính xác.
function runwayFee(task: Json) {
  if (!["SUCCEEDED", "FAILED", "CANCELLED"].includes(String(task.status))) return undefined;
  const cost = task.cost;
  if (!cost || typeof cost !== "object" || !("credits" in cost) || typeof cost.credits !== "number") return undefined;
  const value = String(cost.credits);
  if (!/^\d+(?:\.\d{1,4})?$/.test(value)) return undefined;
  const [whole, fraction = ""] = value.split(".");
  const micros = Number(whole + fraction.padEnd(4, "0"));
  return Number.isSafeInteger(micros) ? micros : undefined;
}

export function httpProvider(context: ProviderContext, transport: typeof fetch = fetch): MediaProvider {
  const { model, apiKey, provider } = context;
  const runway = provider === "runway";
  const vilao = provider === "vilao";
  const custom = provider === "custom";
  const base = custom
    ? providerUrl(context.baseUrl ?? "")
    : runway || vilao
      ? providerInfo[provider].baseUrl
      : null;
  if (!base || !apiKey) throw new ProviderFault("unsubmitted");

  async function api(path: string, payload?: FormData | Json) {
    const multipart = payload instanceof FormData;
    const response = await transport(base + "/" + path, {
      method: payload ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + apiKey,
        ...(runway && { "X-Runway-Version": "2024-11-06" }),
        ...(payload && !multipart && { "Content-Type": "application/json" }),
      },
      body: multipart ? payload : payload && JSON.stringify(payload),
      redirect: "manual",
      signal: AbortSignal.timeout(payload ? 180_000 : 60_000),
    });
    if (!response.ok) {
      const id = response.headers.get("x-request-id");
      await response.body?.cancel();
      // ViLao xác nhận chặn tại cổng nếu tài khoản hết tiền. Không suy ra
      // miễn phí từ mã 4xx/5xx khác hoặc từ nội dung báo lỗi tùy ý.
      if (payload && vilao && response.status === 402) {
        throw new ProviderFault("unbilled", validExternalId(id) ? id : undefined);
      }
      throw new ProviderFault(payload ? "ambiguous" : "read", validExternalId(id) ? id : undefined);
    }
    return response;
  }

  // Chỉ dùng giá trị từ phản hồi nội bộ, không chuyển tiếp khóa, không theo chuyển hướng.
  async function outputUrl(value: unknown, video: boolean) {
    if (typeof value !== "string" || value.length > 8192) throw new InvalidMedia();
    const url = new URL(value);
    // API tự khai báo thường để ảnh ở máy chủ tệp riêng. Vẫn chỉ nhận https công khai và không gửi khóa.
    if (custom && !video) {
      if (url.username || url.password || !providerUrl(url.origin)) throw new InvalidMedia();
    } else if (
      url.origin !== (video ? RUNWAY_OUTPUT : VILAO) ||
      url.username ||
      url.password ||
      url.hash ||
      !(video ? /^\/[\w./-]+\.mp4$/ : /^\/v1\/images\/[\w/-]+\.(?:png|jpe?g)$/).test(url.pathname)
    ) {
      throw new InvalidMedia();
    }
    const response = await transport(url, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    return delivery(response, video ? ["video/mp4"] : ["image/png", "image/jpeg"]);
  }

  async function images(response: Response, count: number): Promise<Receipt> {
    const id = response.headers.get("x-request-id");
    const externalId = validExternalId(id) ? id : undefined;
    try {
      const { data } = await json(response, MAX_JSON);
      if (!Array.isArray(data) || data.length !== count) throw new InvalidMedia();
      const files: Delivery[] = [];
      for (const item of data) {
        const { url, b64_json: encoded } = record(item);
        if ((url != null) === (encoded != null)) throw new InvalidMedia();
        files.push(typeof encoded === "string" ? embedded(encoded) : await outputUrl(url, false));
      }
      return { status: "complete", files, externalId };
    } catch {
      throw new ProviderFault("ambiguous", externalId);
    }
  }

  function status(data: Json, expectedId?: string): Receipt {
    const externalId = data.id;
    if (
      !validExternalId(externalId) ||
      (expectedId && externalId !== expectedId) ||
      (!custom && data.model !== undefined && data.model !== model)
    )
      throw new InvalidMedia();
    const state = data.status;
    const actualMicros = runway ? runwayFee(data) : undefined;
    const terminal = { externalId, ...(actualMicros !== undefined && { actualMicros }) };
    if (state === (runway ? "SUCCEEDED" : "completed")) return { ...terminal, status: "complete" };
    if (state === (runway ? "FAILED" : "failed") || (runway && state === "CANCELLED")) {
      return { ...terminal, status: "failed" };
    }
    if (
      !expectedId ||
      (runway ? ["PENDING", "THROTTLED", "RUNNING"] : ["queued", "in_progress"]).includes(String(state))
    ) {
      return { externalId, status: "waiting" };
    }
    throw new InvalidMedia();
  }

  const path = (id: string, content = false) => {
    if (!validExternalId(id)) throw new InvalidMedia();
    return runway ? "tasks/" + id : `videos/${id}${content ? "/content" : ""}` + (vilao ? "?model=" + encodeURIComponent(model) : "");
  };

  async function submit(request: MediaRequest, files: InputFile[]): Promise<Receipt> {
    if (!supportsMedia({ request, provider, model })) throw new ProviderFault("unsubmitted");
    const input = parseMedia(request);
    try {
      checkAssets(input, files, provider);
      if (files.some((file) => file.bytes.byteLength !== file.sizeBytes)) throw new InvalidMedia();
    } catch {
      throw new ProviderFault("unsubmitted");
    }
    if (input.kind === "audio") {
      const response = await api("audio/speech", {
        model,
        input: input.text,
        voice: input.voice,
        response_format: "wav",
      });
      const externalId = response.headers.get("x-request-id");
      return {
        status: "complete",
        files: [{ ...delivery(response, ["audio/wav", "audio/x-wav", "audio/wave"]), mimeType: "audio/wav" }],
        ...(validExternalId(externalId) && { externalId }),
      };
    }
    const { prompt, count, quality } = input;
    if (input.kind === "image") {
      const body = {
        prompt,
        model,
        n: count,
        size: imageDimensions(input),
        // Tên chất lượng tự đặt chỉ để hiện cho người dùng, gửi đi sẽ bị từ chối.
        ...(quality &&
          (!isGeneric(provider, model) || sentQualities.some((q) => q.toLowerCase() === quality.toLowerCase())) && {
            quality: quality.toLowerCase(),
          }),
      };
      // Dòng gpt-image của OpenAI luôn trả base64 và từ chối tham số này; ViLao thì cần.
      const format = custom && model.includes("gpt-image") ? {} : { response_format: "b64_json" };
      if (!input.edit) return images(await api("images/generations", { ...body, ...format }), count);
      const form = new FormData();
      for (const [key, value] of Object.entries(body)) form.set(key, String(value));
      files.forEach((file, i) => {
        const name = `ref-${i}.${file.codec === "png" ? "png" : "jpg"}`;
        form.append(files.length === 1 ? "image" : "image[]", new Blob([file.bytes], { type: file.mimeType }), name);
      });
      return images(await api("images/edits", form), count);
    }
    const size = videoDimensions(input);
    if (!runway) {
      const response = await api("videos", { model, prompt, seconds: String(input.durationMs! / 1000), size });
      return status(await json(response));
    }
    const common = {
      model,
      promptText: prompt,
      audio: input.includeAudio ?? false,
      ...(input.mode !== "edit" && { duration: input.durationMs! / 1000 }),
    };
    const refs = files.map((file) => ({
      role: file.role,
      uri: `data:${file.mimeType};base64,${file.bytes.toBase64()}`,
    }));
    const ratio = size.replace("x", ":");
    if (input.mode === "frames") {
      return status(
        await json(
          await api("image_to_video", {
            ...common,
            ratio,
            promptImage: refs.map(({ role, uri }) => ({ uri, position: role })),
          }),
        ),
      );
    }
    if (input.mode === "edit" || input.mode === "extend") {
      return status(
        await json(
          await api("video_to_video", {
            ...common,
            mode: input.mode,
            ratio: "auto_" + (input.resolution ?? "720p"),
            promptVideo: refs[0]!.uri,
          }),
        ),
      );
    }
    const references = refs.filter((f) => f.role === "reference").map(({ uri }) => ({ uri }));
    const referenceVideos = refs.filter((f) => f.role === "video_reference").map(({ uri }) => ({ uri, type: "video" }));
    return status(
      await json(
        await api("text_to_video", {
          ...common,
          ratio,
          ...(references.length && { references }),
          ...(referenceVideos.length && { referenceVideos }),
        }),
      ),
    );
  }

  return {
    ...(runway && {
      async cost(id: string) {
        try {
          return status(await json(await api(path(id))), id).actualMicros ?? null;
        } catch {
          throw new ProviderFault("read");
        }
      },
    }),
    async submit(request, files) {
      try {
        return await submit(request, files);
      } catch (error) {
        throw error instanceof ProviderFault ? error : new ProviderFault("ambiguous");
      }
    },
    async poll(id) {
      try {
        return status(await json(await api(path(id))), id);
      } catch {
        throw new ProviderFault("read");
      }
    },
    async fetch(id) {
      try {
        if (!runway) return [delivery(await api(path(id, true)), ["video/mp4"])];
        // Liên kết ký có hạn, chỉ giữ trong bộ nhớ của lần đọc này.
        const task = await json(await api(path(id)));
        if (status(task, id).status !== "complete" || !Array.isArray(task.output) || task.output.length !== 1) {
          throw new InvalidMedia();
        }
        return [await outputUrl(task.output[0], true)];
      } catch {
        throw new ProviderFault("read");
      }
    },
  };
}
