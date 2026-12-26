import { InvalidMedia } from "./media-metadata.ts";

export type Json = Record<string, unknown>;
export function record(data: unknown): Json {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new InvalidMedia();
  return data as Json;
}

// Giới hạn cả phản hồi nén, không dựa vào Content-Length từ bên ngoài.
export async function json(response: Response, limit = 64 * 1024) {
  if (!response.body) throw new InvalidMedia();
  let size = 0;
  let result = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new InvalidMedia();
    result += decoder.decode(chunk, { stream: true });
  }
  return record(JSON.parse(result + decoder.decode()));
}
