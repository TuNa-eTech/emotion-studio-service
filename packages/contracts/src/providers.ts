import type { AiAssetRole } from "./ai.ts";
import { callStyles, type ModelMapping, standardMapping, suggestMapping } from "./mapping.ts";
import type { PriceRule, StudioModel, StudioProvider } from "./studio.ts";

/** Nơi gọi của từng loại nhà cung cấp. `null` nghĩa là không gọi mạng hoặc người quản trị tự nhập. */
export const providerInfo: Record<StudioProvider, { name: string; baseUrl: string | null }> = {
  vilao: { name: "ViLao", baseUrl: "https://api.vilao.ai/v1" },
  runway: { name: "Runway", baseUrl: "https://api.dev.runwayml.com/v1" },
  custom: { name: "API tương thích OpenAI", baseUrl: null },
  simulated: { name: "Mô phỏng cục bộ", baseUrl: null },
};

/**
 * Chuẩn hóa URL gốc, hoặc trả null nếu không dùng được. Khóa API sẽ được gửi tới đây, nên chỉ nhận
 * https với tên miền công khai: không cổng, tài khoản, tham số, địa chỉ IP hay tên nội bộ.
 */
export function providerUrl(raw: string): string | null {
  const match = /^https:\/\/((?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,63})((?:\/[\w.~-]+)*)\/*$/i.exec(raw.trim());
  if (!match) return null;
  const host = match[1]!.toLowerCase();
  const path = match[2]!;
  if (/(?:^|\.)(?:localhost|local|localdomain|internal|intranet|lan|home|corp|arpa)$/.test(host)) return null;
  if (path.split("/").some((part) => part === "." || part === "..")) return null;
  // Dán nhầm cả đường dẫn của một thao tác thì mọi lệnh gọi sau đó đều sai.
  if (/\/(?:images|audio|videos|chat|models|responses|completions)(?:\/|$)/i.test(path)) return null;
  return "https://" + host + path;
}

type Capability = StudioModel["capability"];
/** Các lựa chọn mà adapter nhận cho một model. CMS dựng form từ đây, máy chủ vẫn kiểm tra lại khi công bố. */
export interface MediaChoices {
  qualities: string[];
  /** Tên chất lượng chỉ để hiện cho người dùng, nên được đặt tự do. */
  freeQuality: boolean;
  aspectRatios: string[];
  resolutions: string[];
  durationsMs: number[];
  roles: AiAssetRole[];
  maxReferences: number;
  maxCount: number;
  audio: boolean;
}
export type ModelSetup = Omit<StudioModel, "enabled" | "isDefault" | "providerAccountId" | "model" | "evidence" | "refundPercent">;

/** Các mức được gửi cho API tương thích OpenAI. Tên khác chỉ hiện cho người dùng. */
export const sentQualities = ["Low", "Medium", "High", "Standard", "HD"];
const seconds = (...values: number[]) => values.map((n) => n * 1000);
const none: MediaChoices = {
  qualities: ["Standard"],
  freeQuality: true,
  aspectRatios: [],
  resolutions: [],
  durationsMs: [],
  roles: [],
  maxReferences: 0,
  maxCount: 1,
  audio: false,
};

const known: Partial<Record<StudioProvider, Partial<Record<Capability, string>>>> = {
  vilao: {
    "image.generate.v1": "gpt-image-2",
    "image.edit.v1": "gpt-image-2",
    "video.generate.v1": "sora-2",
    "speech.generate.v1": "tts-1",
  },
  runway: { "video.generate.v1": "happywan", "video.edit.v1": "happywan", "video.extend.v1": "happywan" },
  simulated: {
    "image.generate.v1": "fixture",
    "image.edit.v1": "fixture",
    "video.generate.v1": "fixture",
    "video.edit.v1": "fixture",
    "video.extend.v1": "fixture",
    "speech.generate.v1": "fixture",
  },
};
/** Model đã có bộ xử lý viết riêng theo tài liệu của nhà cung cấp. */
export const knownModel = (provider: StudioProvider, capability: Capability) => known[provider]?.[capability] ?? null;
export const isKnownModel = (provider: StudioProvider, model: string) =>
  Object.values(known[provider] ?? {}).includes(model);

/** Gọi theo dạng API chung, thay vì bộ xử lý viết riêng cho Runway hay ba model ViLao có trong tài liệu. */
export const isMapped = (provider: string, model: string, mapping?: ModelMapping | null) =>
  provider === "custom" || (provider === "vilao" && (!!mapping || !isKnownModel(provider, model)));
/** Cách gọi thật sự được dùng. null khi có bộ xử lý viết riêng hoặc chưa làm được mục đích này. */
export function resolveMapping(provider: string, model: string, capability: Capability, mapping?: ModelMapping | null) {
  return isMapped(provider, model, mapping) ? (mapping ?? standardMapping(capability)) : null;
}

/** Tỷ lệ gửi nguyên văn. Dạng điểm ảnh chỉ có các cỡ mà API ảnh của OpenAI nhận. */
export const sentRatios = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "16:9", "9:16", "21:9"];
function mappedChoices(m: ModelMapping, capability: Capability): MediaChoices | null {
  if (!callStyles(capability).includes(m.style)) return null;
  if (m.style === "speech") return none;
  if (m.style === "videos")
    return {
      ...none,
      aspectRatios: m.size === "none" ? [] : ["16:9", "9:16"],
      resolutions: m.size === "pixels" ? ["720p", "1080p"] : [],
      durationsMs: seconds(4, 5, 6, 8, 10, 12, 15, 20, 30),
    };
  return {
    ...none,
    qualities: m.sendQuality ? [...sentQualities, "Auto"] : none.qualities,
    aspectRatios: m.size === "none" ? [] : m.size === "ratio" ? sentRatios : ["1:1", "2:3", "3:2", "16:9", "9:16"],
    resolutions: m.size === "pixels" ? ["1K"] : [],
    // Một lượt chat chỉ chắc chắn trả một ảnh.
    maxCount: m.style === "images" ? 2 : 1,
    ...(capability === "image.edit.v1" && { roles: ["reference"], maxReferences: 4 }),
  };
}

/** null khi chưa có bộ xử lý cho mục đích này. */
export function mediaChoices(
  provider: StudioProvider,
  model: string,
  capability: Capability,
  mapping?: ModelMapping | null,
): MediaChoices | null {
  const image = capability === "image.generate.v1" || capability === "image.edit.v1";
  if (provider === "simulated") {
    if (!knownModel(provider, capability)) return null;
    if (image) return { ...none, aspectRatios: ["1:1"], resolutions: ["1x1"], ...(capability === "image.edit.v1" && { roles: ["reference"], maxReferences: 4 }), maxCount: 2 };
    if (capability === "speech.generate.v1") return none;
    const video = { ...none, aspectRatios: ["16:9"], resolutions: ["720p"], durationsMs: [5000] };
    return capability === "video.generate.v1"
      ? { ...video, roles: ["first", "last", "reference", "video_reference"], maxReferences: 4 }
      : { ...video, roles: ["source"], maxReferences: 1 };
  }
  if (provider === "runway") {
    if (!knownModel(provider, capability)) return null;
    const video = { ...none, aspectRatios: ["16:9", "9:16"], resolutions: ["720p", "1080p"], audio: true };
    const durationsMs = seconds(2, 3, 5, 8, 10, 15, 20, 30, 45);
    if (capability === "video.generate.v1")
      return { ...video, durationsMs, roles: ["first", "last", "reference", "video_reference"], maxReferences: 4 };
    return { ...video, durationsMs: capability === "video.extend.v1" ? durationsMs : [], roles: ["source"], maxReferences: 1 };
  }
  if (isMapped(provider, model, mapping)) {
    const used = resolveMapping(provider, model, capability, mapping);
    return used && mappedChoices(used, capability);
  }
  // Còn lại là ba model ViLao có bộ xử lý viết theo tài liệu.
  if (!Object.entries(known.vilao!).some(([key, name]) => key === capability && name === model)) return null;
  if (image)
    return {
      ...none,
      qualities: ["Low", "Medium", "High"],
      freeQuality: false,
      aspectRatios: ["1:1", "2:3", "3:2"],
      resolutions: ["1K"],
      maxCount: 2,
      ...(capability === "image.edit.v1" && { roles: ["reference"], maxReferences: 4 }),
    };
  if (capability === "speech.generate.v1") return none;
  return { ...none, aspectRatios: ["16:9", "9:16"], resolutions: ["720p"], durationsMs: seconds(4, 8, 12) };
}

/** Cấu hình khởi đầu chạy được cho một model mới. Giá để trống vì chỉ người quản trị biết. */
export function modelSetup(
  provider: StudioProvider,
  model: string,
  capability: Capability,
  chosen?: ModelMapping | null,
): ModelSetup | null {
  const mapping = isMapped(provider, model, chosen) ? (chosen ?? suggestMapping(model, capability)) : null;
  const choices = mediaChoices(provider, model, capability, mapping);
  if (!choices) return null;
  const image = capability.startsWith("image.");
  const video = capability.startsWith("video.");
  // ViLao niêm yết theo lần gọi; nơi khác thường tính theo ảnh, giây hoặc ký tự.
  const unit: PriceRule["unit"] = provider === "vilao" ? "request" : image
    ? "image"
    : capability === "video.edit.v1"
      ? "input_ms"
      : capability === "video.extend.v1"
        ? "extension_ms"
        : video
          ? "output_ms"
          : "character";
  const edits = capability !== "image.generate.v1" && capability !== "video.generate.v1" && !!choices.roles.length;
  const durations = choices.durationsMs;
  return {
    capability,
    quality: image && choices.qualities.includes("Medium") ? "Medium" : choices.qualities[0]!,
    ...(mapping && { mapping }),
    aspectRatios: video
      ? choices.aspectRatios
      : choices.aspectRatios.filter((ratio) => (mapping?.size === "ratio" ? ["1:1", "16:9", "9:16"] : ["1:1", "2:3", "3:2"]).includes(ratio)),
    resolutions: video ? choices.resolutions.slice(0, 1) : [],
    durationsMs: durations.length > 3 ? durations.filter((ms) => ms === 5000 || ms === 10_000) : durations,
    roles: edits ? choices.roles : [],
    maxReferences: edits ? 1 : 0,
    allowAudio: false,
    maxCount: 1,
    price: { unit, per: unit === "image" || unit === "request" ? 1 : 1000, costMicros: null, manualCredits: null, formula: null },
  };
}

type Fitted = Pick<StudioModel, "aspectRatios" | "resolutions" | "durationsMs" | "maxCount" | "quality">;
/** Đổi cách gọi thì bỏ những lựa chọn không còn gửi được, giữ lại phần vẫn hợp lệ. */
export function fitOptions(provider: StudioProvider, m: StudioModel, mapping?: ModelMapping): Fitted | null {
  const choices = mediaChoices(provider, m.model, m.capability, mapping);
  const setup = modelSetup(provider, m.model, m.capability, mapping);
  if (!choices || !setup) return null;
  const keep = <T>(current: T[], allowed: T[], initial: T[]) => {
    const kept = current.filter((v) => allowed.includes(v));
    return kept.length ? kept : initial;
  };
  const durationsMs = mapping?.fixedDuration
    ? [m.durationsMs[0] ?? setup.durationsMs[0]!]
    : keep(m.durationsMs, choices.durationsMs, setup.durationsMs);
  return {
    aspectRatios: keep(m.aspectRatios, choices.aspectRatios, setup.aspectRatios),
    resolutions: keep(m.resolutions, choices.resolutions, setup.resolutions),
    durationsMs,
    maxCount: Math.min(m.maxCount, choices.maxCount),
    quality: choices.freeQuality || choices.qualities.includes(m.quality) ? m.quality : setup.quality,
  };
}
