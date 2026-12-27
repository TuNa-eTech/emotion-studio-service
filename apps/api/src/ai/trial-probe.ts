const LIMIT = 12 * 1024 * 1024;
const secrets = /\b(?:sk|pk|pat|key)-[A-Za-z0-9_-]{6,}/g;

function shorten(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    // Bỏ tham số của liên kết ký sẵn, vì ai có nó đều tải được tệp, và bỏ dữ liệu ảnh nằm trong chữ.
    const text = value
      .replace(/(https?:\/\/[^\s?"')]+)\?[^\s"')]*/g, "$1?…")
      .replace(/;base64,[A-Za-z0-9+/=]+/g, ";base64,…");
    return text.length > 160 ? `${text.slice(0, 80)}… (${value.length} ký tự)` : text;
  }
  if (!value || typeof value !== "object") return value;
  if (depth > 5) return "…";
  if (Array.isArray(value)) return value.slice(0, 2).map((item) => shorten(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 20)
      .map(([key, item]) => [key, shorten(item, depth + 1)]),
  );
}

/** Tóm tắt phản hồi đủ để biết dạng dữ liệu, không kèm khóa hay nội dung tệp. */
export function outline(body: string, apiKey: string): string {
  let text: string;
  try {
    text = JSON.stringify(shorten(JSON.parse(body)), null, 1);
  } catch {
    text = String(shorten(body.replace(/\s+/g, " ")));
  }
  return (apiKey ? text.replaceAll(apiKey, "•••") : text).replace(secrets, "•••").slice(0, 1500);
}

/** Bọc `fetch` để giữ lại mã HTTP và phản hồi chữ gần nhất. Chỉ dùng cho lần chạy thử. */
export function recorder(apiKey: string, transport: typeof fetch = fetch) {
  const seen: { httpStatus: number | null; response: string | null } = { httpStatus: null, response: null };
  const record: typeof fetch = async (input, init) => {
    // Lệnh tải tệp từ liên kết trả về không kèm header; giữ lại phản hồi của API trước đó.
    if (!init?.headers) return transport(input, init);
    seen.httpStatus = null;
    seen.response = null;
    const response = await transport(input, init);
    seen.httpStatus = response.status;
    const type = response.headers.get("content-type") ?? "";
    if (!response.body || !/json|text/.test(type)) return response;
    let size = 0;
    const decoder = new TextDecoder();
    let body = "";
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > LIMIT) throw new Error("Phản hồi quá lớn");
      body += decoder.decode(chunk, { stream: true });
    }
    body += decoder.decode();
    seen.response = body ? outline(body, apiKey) : null;
    return new Response(body || null, { status: response.status, headers: response.headers });
  };
  return { record, seen };
}
