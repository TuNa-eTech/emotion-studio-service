import { InvalidMedia } from "./media-metadata.ts";
import { type Json, record } from "./bounded-json.ts";

export type Found = { url: string } | { base64: string };

function locate(value: unknown): Found | null {
  if (typeof value !== "string") return null;
  const inline = /^data:image\/(?:png|jpe?g);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (inline) return { base64: inline[1]! };
  return value.startsWith("https://") ? { url: value } : null;
}

function inText(text: string): Found[] {
  const inline = [...text.matchAll(/data:image\/(?:png|jpe?g);base64,([A-Za-z0-9+/]+={0,2})/g)];
  if (inline.length) return inline.map((m) => ({ base64: m[1]! }));
  // Ưu tiên ảnh Markdown: phần chữ có thể kèm liên kết khác không phải ảnh.
  const markdown = [...text.matchAll(/!\[[^\]]*\]\(\s*(https:\/\/[^\s)]+)/g)];
  const links = markdown.length ? markdown.map((m) => m[1]!) : (text.match(/https:\/\/[^\s"'<>()[\]]+/g) ?? []);
  return links.map((url) => ({ url }));
}

function inPart(part: unknown): Found[] {
  if (!part || typeof part !== "object") return [];
  const { image_url: image, url, b64_json: encoded, text, inline_data: gemini } = part as Json;
  if (typeof encoded === "string") return [{ base64: encoded }];
  if (gemini && typeof gemini === "object" && "data" in gemini && typeof gemini.data === "string")
    return [{ base64: gemini.data }];
  const found = locate(image && typeof image === "object" && "url" in image ? image.url : (image ?? url));
  return found ? [found] : typeof text === "string" ? inText(text) : [];
}

/**
 * Chuẩn OpenAI không quy định ảnh nằm ở đâu trong trả lời chat, nên mỗi người bán đặt một chỗ:
 * `message.images`, mảng `content`, hoặc liên kết hay data URI trong chữ.
 */
export function chatImages(body: Json, count: number): Found[] {
  const choice = Array.isArray(body.choices) ? record(body.choices[0]) : {};
  const { images, content } = (choice.message ?? {}) as Json;
  const found = [
    ...(Array.isArray(body.data) ? body.data.flatMap(inPart) : []),
    ...(Array.isArray(images) ? images.flatMap(inPart) : []),
    ...(Array.isArray(content) ? content.flatMap(inPart) : typeof content === "string" ? inText(content) : []),
  ];
  if (found.length < count) throw new InvalidMedia();
  return found.slice(0, count);
}
