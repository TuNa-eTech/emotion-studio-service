import { type AiAsset, callStyles, ErrorCode, Id, type ModelMapping, resolveMapping, type StudioModel } from "@app-hub/contracts";
import { z } from "zod";
import { AppError } from "../lib/errors.ts";

export type MediaRequest = { capability: string; input: unknown };
export type MediaSelection = { request: MediaRequest; provider: string; model: string; mapping?: ModelMapping };
const Role = z.enum(["first", "last", "source", "reference", "video_reference"]);
export type VerifiedAsset = AiAsset & { role: z.infer<typeof Role> };

// Đọc lại ảnh chụp cấu hình tại ranh giới Worker. Không cho phép đường dẫn,
// tham số nhà cung cấp hoặc URL tùy ý lọt vào thân lệnh gửi.
const Visual = z.strictObject({
  prompt: z.string().trim().min(1).max(16_000),
  assets: z
    .array(z.strictObject({ role: Role, assetId: Id }))
    .max(4)
    .default([]),
  count: z.int().positive().max(2).default(1),
  quality: z.string().max(40).optional(),
  aspectRatio: z.string().max(16).optional(),
  resolution: z.string().max(24).optional(),
  durationMs: z.int().positive().max(60_000).optional(),
  includeAudio: z.boolean().optional(),
});
const Speech = z.strictObject({ text: z.string().trim().min(1).max(4096), voice: z.string().min(1).max(200) });
export const unsupported = () =>
  new AppError(
    ErrorCode.safeParse("unsupported_options").data ?? "invalid_state",
    "Tổ hợp tư liệu và thông số chưa được hỗ trợ",
  );

export function parseMedia(request: MediaRequest) {
  if (request.capability === "speech.generate.v1") {
    const speech = Speech.safeParse(request.input);
    if (!speech.success) throw unsupported();
    return { kind: "audio" as const, ...speech.data, assets: [], count: 1 };
  }
  const parsed = Visual.safeParse(request.input);
  if (!parsed.success) throw unsupported();
  const data = parsed.data;
  const roles = data.assets.map((a) => a.role);
  const refs = roles.every((role) => role === "reference");
  switch (request.capability) {
    case "image.generate.v1":
    case "image.edit.v1": {
      const edit = request.capability === "image.edit.v1";
      const hasInputs = roles.length > 0;
      if (edit !== hasInputs || data.durationMs || data.includeAudio || !refs) throw unsupported();
      return { kind: "image" as const, ...data, edit };
    }
    case "video.generate.v1": {
      const frames = roles[0] === "first" && (roles.length === 1 || (roles.length === 2 && roles[1] === "last"));
      if (
        data.count !== 1 ||
        !data.durationMs ||
        (!frames && !roles.every((r) => r === "reference" || r === "video_reference"))
      ) {
        throw unsupported();
      }
      return { kind: "video" as const, ...data, mode: frames ? "frames" : "generate" };
    }
    case "video.edit.v1":
    case "video.extend.v1": {
      const edit = request.capability === "video.edit.v1";
      if (data.count !== 1 || roles.length !== 1 || roles[0] !== "source" || (!edit && !data.durationMs))
        throw unsupported();
      return { kind: "video" as const, ...data, mode: edit ? "edit" : "extend" };
    }
    default:
      throw unsupported();
  }
}
export type ParsedMedia = ReturnType<typeof parseMedia>;

export function imageDimensions(input: Extract<ParsedMedia, { kind: "image" }>) {
  const sizes: Record<string, string> = {
    "1:1": "1024x1024",
    "2:3": "1024x1536",
    "3:2": "1536x1024",
    "16:9": "1792x1024",
    "9:16": "1024x1792",
  };
  const size = sizes[input.aspectRatio ?? "1:1"];
  if (typeof size !== "string" || (input.resolution && ![size, "1K"].includes(input.resolution))) throw unsupported();
  return size;
}

export function videoDimensions(input: Extract<ParsedMedia, { kind: "video" }>) {
  const landscape = (input.aspectRatio ?? "16:9") === "16:9";
  if (!landscape && input.aspectRatio !== "9:16") throw unsupported();
  switch (input.resolution ?? "720p") {
    case "720p":
      return landscape ? "1280x720" : "720x1280";
    case "1080p":
      return landscape ? "1920x1080" : "1080x1920";
    default:
      throw unsupported();
  }
}

// Giọng có trong API lời đọc của OpenAI. Giọng lạ sẽ bị từ chối sau khi đã gửi, nên chặn trước.
const VOICES = "alloy ash ballad cedar coral echo fable marin nova onyx sage shimmer verse".split(" ");

/** null khi model có bộ xử lý viết riêng. */
export const mappingOf = ({ provider, model, mapping, request }: MediaSelection) =>
  resolveMapping(provider, model, request.capability as StudioModel["capability"], mapping);

/** Kích thước ghi theo đúng cách model nhận, hoặc undefined khi không gửi. */
export function sentSize(input: Exclude<ParsedMedia, { kind: "audio" }>, mapping: ModelMapping) {
  if (mapping.size === "pixels") return input.kind === "image" ? imageDimensions(input) : videoDimensions(input);
  if (input.resolution || (mapping.size === "none" && input.aspectRatio)) throw unsupported();
  return input.aspectRatio;
}

function supportsMapped(data: ParsedMedia, mapping: ModelMapping) {
  if (data.kind === "audio") return VOICES.includes(data.voice);
  sentSize(data, mapping);
  if (data.kind === "image") return mapping.style === "images" || data.count === 1;
  const ms = data.durationMs;
  return (
    data.mode === "generate" &&
    !data.assets.length &&
    !data.includeAudio &&
    ms != null &&
    ms >= 1000 &&
    (mapping.fixedDuration || ms % 1000 === 0)
  );
}

export function supportsMedia(selection: MediaSelection): boolean {
  const { provider, model, request } = selection;
  try {
    const data = parseMedia(request);
    if (provider === "simulated") {
      if (data.kind === "audio") return true;
      if (data.kind === "image") return (data.aspectRatio ?? "1:1") === "1:1" && (data.resolution ?? "1x1") === "1x1";
      return data.durationMs === 5000 && !data.includeAudio && videoDimensions(data) === "1280x720";
    }
    const mapping = mappingOf(selection);
    if (mapping) {
      return callStyles(request.capability as StudioModel["capability"]).includes(mapping.style) && supportsMapped(data, mapping);
    }
    if (data.kind === "audio") {
      return provider === "vilao" && model === "tts-1" && ["alloy", "echo", "nova"].includes(data.voice);
    }
    if (data.kind === "image") {
      return (
        provider === "vilao" &&
        model === "gpt-image-2" &&
        ["1:1", "2:3", "3:2"].includes(data.aspectRatio ?? "1:1") &&
        Boolean(imageDimensions(data)) &&
        (data.quality === undefined || ["low", "medium", "high"].includes(data.quality.toLowerCase()))
      );
    }
    const ms = data.durationMs;
    if (!videoDimensions(data) || (ms != null && ms % 1000 !== 0 && data.mode !== "edit")) return false;
    if (provider === "vilao") {
      return (
        model === "sora-2" &&
        !data.assets.length &&
        (data.resolution ?? "720p") === "720p" &&
        !data.includeAudio &&
        [4000, 8000, 12000].includes(ms ?? 0)
      );
    }
    return (
      provider === "runway" &&
      model === "happywan" &&
      (data.mode === "edit" || (ms != null && ms >= 2000 && ms <= 45000))
    );
  } catch {
    return false;
  }
}

export function checkAssets(input: ParsedMedia, assets: VerifiedAsset[], provider?: string) {
  if (
    input.assets.length !== assets.length ||
    input.assets.some((ref, i) => ref.role !== assets[i]?.role || ref.assetId !== assets[i]?.assetId)
  )
    throw unsupported();
  let total = 0;
  for (const asset of assets) {
    const video = asset.role === "video_reference" || (asset.role === "source" && input.kind === "video");
    if (video !== (asset.mimeType === "video/mp4")) throw unsupported();
    if (input.kind === "video") {
      if (asset.hasAudio && !input.includeAudio) throw unsupported();
      if (
        asset.role === "source" &&
        input.mode === "edit" &&
        input.durationMs &&
        input.durationMs !== asset.durationMs
      ) {
        throw unsupported();
      }
      if (provider === "runway") {
        // URL data: tối đa 5 MiB sau mã hóa. Giữ giới hạn bổ sung cho toàn bộ yêu cầu.
        if (
          asset.sizeBytes > 3_800_000 ||
          (video && (!asset.durationMs || asset.durationMs < 2000 || asset.durationMs > 45000))
        ) {
          throw unsupported();
        }
        if (asset.role === "source" && input.aspectRatio) {
          const [w, h] = input.aspectRatio.split(":").map(Number);
          if (!w || !h || asset.width * h !== asset.height * w) throw unsupported();
        }
      }
    }
    total += asset.sizeBytes;
  }
  if (total > (provider === "runway" ? 6 : 16) * 1024 * 1024) throw unsupported();
}
