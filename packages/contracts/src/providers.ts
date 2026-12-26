import type { AiAssetRole } from "./ai.ts";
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

/** null khi chưa có bộ xử lý cho mục đích này. */
export function mediaChoices(provider: StudioProvider, model: string, capability: Capability): MediaChoices | null {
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
  const exact = provider === "vilao" && isKnownModel(provider, model);
  if (exact && !Object.entries(known.vilao!).some(([key, name]) => key === capability && name === model)) return null;
  if (image) {
    return {
      ...none,
      qualities: exact ? ["Low", "Medium", "High"] : [...sentQualities, "Auto"],
      freeQuality: !exact,
      aspectRatios: ["1:1", "2:3", "3:2", ...(exact ? [] : ["16:9", "9:16"])],
      resolutions: ["1K"],
      maxCount: 2,
      ...(capability === "image.edit.v1" && { roles: ["reference"], maxReferences: 4 }),
    };
  }
  if (capability === "speech.generate.v1") return none;
  if (capability === "video.generate.v1") {
    return {
      ...none,
      aspectRatios: ["16:9", "9:16"],
      resolutions: exact ? ["720p"] : ["720p", "1080p"],
      durationsMs: exact ? seconds(4, 8, 12) : seconds(4, 5, 6, 8, 10, 12, 15, 20),
    };
  }
  return null;
}

/** Cấu hình khởi đầu chạy được cho một model mới. Giá để trống vì chỉ người quản trị biết. */
export function modelSetup(provider: StudioProvider, model: string, capability: Capability): ModelSetup | null {
  const choices = mediaChoices(provider, model, capability);
  if (!choices) return null;
  const image = capability.startsWith("image.");
  const video = capability.startsWith("video.");
  const unit: PriceRule["unit"] = image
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
    aspectRatios: choices.aspectRatios.filter((ratio) => !["16:9", "9:16"].includes(ratio) || video),
    resolutions: video ? choices.resolutions.slice(0, 1) : [],
    durationsMs: durations.length > 3 ? durations.filter((ms) => ms === 5000 || ms === 10_000) : durations,
    roles: edits ? choices.roles : [],
    maxReferences: edits ? 1 : 0,
    allowAudio: false,
    maxCount: 1,
    price: { unit, per: unit === "image" ? 1 : 1000, costMicros: null, manualCredits: null, formula: null },
  };
}
