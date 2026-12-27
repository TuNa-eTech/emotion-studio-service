import { z } from "zod";
import type { StudioModel } from "./studio.ts";

type Capability = StudioModel["capability"];

/** Các dạng API mà Worker biết gọi. Thêm dạng mới cần viết bộ xử lý, không nhập tự do được. */
export const CallStyle = z.enum(["images", "chat_image", "videos", "speech"]);
export type CallStyle = z.infer<typeof CallStyle>;
export const callStyleInfo: Record<CallStyle, { name: string; path: string }> = {
  images: { name: "Images API", path: "/images/generations, /images/edits" },
  chat_image: { name: "Chat trả ảnh", path: "/chat/completions" },
  videos: { name: "Videos API", path: "/videos" },
  speech: { name: "Speech API", path: "/audio/speech" },
};

/**
 * Cách đổi yêu cầu chung của app sang đúng dạng mà một model nhận. Cùng một nhà cung cấp có thể có
 * nhiều người bán, nên hai model cạnh nhau vẫn cần cách gọi khác nhau.
 */
export const ModelMapping = z.strictObject({
  style: CallStyle,
  /** `pixels`: 1024x1024. `ratio`: 1:1. `none`: model tự quyết, không gửi. */
  size: z.enum(["pixels", "ratio", "none"]),
  sendQuality: z.boolean(),
  /** Model luôn trả một thời lượng: không gửi số giây và không so thời lượng tệp với yêu cầu. */
  fixedDuration: z.boolean(),
});
export type ModelMapping = z.infer<typeof ModelMapping>;

/** Chuỗi so sánh ổn định. Rỗng khi model dùng bộ xử lý viết riêng. Đang lưu trong D1, không đổi cách ghép. */
export const mappingKey = (m?: ModelMapping | null) =>
  m ? [m.style, m.size, m.sendQuality ? "quality" : "-", m.fixedDuration ? "fixed" : "-"].join("/") : "";

/** Rỗng khi chưa có dạng API chung nào làm được mục đích này. */
export function callStyles(capability: Capability): CallStyle[] {
  if (capability === "image.generate.v1" || capability === "image.edit.v1") return ["images", "chat_image"];
  if (capability === "video.generate.v1") return ["videos"];
  return capability === "speech.generate.v1" ? ["speech"] : [];
}

/** Dạng chuẩn của OpenAI, dùng khi model không ghi cách gọi. Không đoán theo tên để dữ liệu đã lưu không đổi nghĩa. */
export function standardMapping(capability: Capability): ModelMapping | null {
  const style = callStyles(capability)[0];
  if (!style) return null;
  return {
    style,
    size: style === "speech" ? "none" : "pixels",
    sendQuality: style === "images",
    fixedDuration: false,
  };
}

export type ModelKind = "image" | "video" | "speech" | "other";
/** Đoán theo tên để gợi ý, vì `/models` không cho biết loại. null khi không đủ dấu hiệu. */
export function guessKind(model: string): ModelKind | null {
  const name = model.toLowerCase();
  if (/video|veo|sora|kling|hailuo|seedance|happywan/.test(name)) return "video";
  if (/image|banana|imagen|flux|dall-?e|seedream|midjourney/.test(name)) return "image";
  if (/whisper|transcri|embed|rerank/.test(name)) return "other";
  if (/(?:^|[^a-z])tts|speech|voice|eleven/.test(name)) return "speech";
  return /(?:^|\/)(?:text$|claude|gpt|o\d|gemini|qwen|deepseek|llama|glm|kimi|grok|mistral)/.test(name) ? "other" : null;
}
export function kindOfCapability(capability: Capability): ModelKind {
  if (capability.startsWith("image.")) return "image";
  if (capability.startsWith("video.")) return "video";
  return capability === "speech.generate.v1" ? "speech" : "other";
}

/** Điểm khởi đầu cho model mới. Người quản trị xem lại, chạy thử rồi mới duyệt. */
export function suggestMapping(model: string, capability: Capability): ModelMapping | null {
  const standard = standardMapping(capability);
  // Người bán các model ảnh của Gemini thường mở qua chat và nhận tỷ lệ thay vì điểm ảnh.
  if (standard?.style === "images" && /gemini|banana/i.test(model))
    return { style: "chat_image", size: "ratio", sendQuality: false, fixedDuration: false };
  return standard;
}
