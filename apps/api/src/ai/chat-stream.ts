import {
  AGENT_MAX_RETRY_MS,
  AGENT_MAX_TOOLS,
  AssistantMessage,
  type AgentEvent,
  type AgentUsage,
  type AgentFailure,
  type AgentDone,
} from "@app-hub/contracts";

const MAX_RAW_BYTES = 64 * 1024 * 1024;
const MAX_EVENT_BYTES = 2 * 1024 * 1024;
const MAX_ANSWER_BYTES = 2 * 1024 * 1024;
const TOOL_PROGRESS_MS = 500;
const MAX_TOKEN_COUNT = 100_000_000;
const encoder = new TextEncoder();

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown) => (typeof v === "string" ? v : "");
const count = (n: unknown) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= MAX_TOKEN_COUNT ? n : undefined;
const messages = {
  provider_busy: "Dịch vụ đang bận, vui lòng thử lại sau",
  provider_failed: "Không nhận được câu trả lời",
  provider_timeout: "Quá thời gian chờ trả lời",
  context_too_long: "Nội dung quá dài, hãy rút gọn hội thoại",
  filtered: "Nội dung bị từ chối",
  closed: "Lượt trò chuyện đã đóng",
};
export type RefusedField =
  "max_tokens" | "max_completion_tokens" | "stream_options" | "reasoning_effort" | "tools" | "image_url";
export class ChatError extends Error {
  // Chỉ error đi vào luồng công khai. Chẩn đoán quản trị không giữ nguyên văn phản hồi.
  httpStatus?: number;
  field?: RefusedField;
  causeKind?: "length" | "connection";
  usage?: AgentUsage;
  readonly error: AgentFailure;
  constructor(code: AgentFailure["code"] = "provider_failed", retryAfterMs?: number) {
    super(messages[code]);
    this.error = { code, message: messages[code], retryAfterMs };
  }
}
/** Không chuyển nguyên văn thông báo có thể chứa khóa hoặc nội dung sang ứng dụng. */
export function providerError(status: number, body: string, retry: string | null = null) {
  if (status >= 300 && status < 400) return new ChatError();
  if (status === 413) return new ChatError("context_too_long");
  const busy =
    [429, 503, 529].includes(status) || /"(?:code|type)"\s*:\s*"(?:rate_limit_exceeded|overloaded_error)"/i.test(body);
  if (busy) {
    const ms = retry ? (Number.isFinite(+retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : NaN;
    return new ChatError(
      "provider_busy",
      Number.isFinite(ms) ? Math.min(AGENT_MAX_RETRY_MS, Math.max(0, Math.round(ms))) : undefined,
    );
  }
  if (
    status === 400 &&
    /context.{0,30}(length|limit|exceed|window)|too many tokens|maximum.{0,12}tokens|(?:prompt|input) is too long/i.test(
      body,
    )
  )
    return new ChatError("context_too_long");
  return new ChatError();
}

function streamError(data: Json, frame: string) {
  const error = obj(data.error);
  const status = [error.status, error.code, data.status].map(Number).find((n) => n >= 400 && n <= 599);
  return providerError(status ?? 400, frame);
}

// Tách theo byte để chỉ giữ một sự kiện dở dang, kể cả khi gói mạng cắt giữa ký tự UTF-8.
async function* frames(response: Response, touch: () => void) {
  if (!response.body) throw new ChatError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const unpack = (block: string) =>
    block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).replace(/^ /, ""))
      .join("\n");
  let raw = 0;
  let size = 0;
  let lineLength = 0;
  let previous = 0;
  let buffer = "";
  let plain: boolean | undefined;
  for await (const bytes of response.body) {
    touch();
    raw += bytes.length;
    if (raw > MAX_RAW_BYTES) throw new ChatError();
    let start = 0;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline + 1;
      const slice = bytes.subarray(start, end);
      size += slice.length;
      if (size > MAX_EVENT_BYTES) throw new ChatError();
      const text = decoder.decode(slice, { stream: true });
      buffer += text;
      if (plain === undefined && text.trimStart()) plain = text.trimStart().startsWith("{");
      lineLength += slice.length;
      const last = slice.length >= 2 ? slice[slice.length - 2] : previous;
      previous = slice[slice.length - 1]!;
      start = end;
      if (newline < 0) break;
      const blank = lineLength === 1 || (lineLength === 2 && last === 13);
      lineLength = 0;
      if (blank && !plain) {
        const frame = unpack(buffer);
        buffer = "";
        size = 0;
        if (frame) yield frame;
      }
    }
  }
  buffer += decoder.decode();
  const frame = plain ? buffer : unpack(buffer);
  if (frame) yield frame;
}
function parts(v: unknown): string {
  if (Array.isArray(v)) return v.map(parts).join("");
  if (typeof v === "string") return v;
  return str(obj(v).text) || str(obj(v).summary) || str(obj(v).content);
}
function tokenCounts(u: Json): AgentUsage | undefined {
  const inputTokens = count(u.prompt_tokens ?? u.input_tokens);
  const outputTokens = count(u.completion_tokens ?? u.output_tokens);
  if (!inputTokens || outputTokens === undefined) return;
  const cached =
    count(obj(u.prompt_tokens_details).cached_tokens ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens) ?? 0;
  return { inputTokens, outputTokens, cachedTokens: Math.min(cached, inputTokens), estimated: false };
}

export type ChatProgress = { chars: number; replacedEmptyInput?: boolean };

/** Giữ bản tin đầy đủ cho lịch sử trong khi ứng dụng hiển thị dần từng phần. */
export async function normalizeChat(
  response: Response,
  reasoning: boolean,
  emit: (e: AgentEvent) => void,
  progress: ChatProgress,
  touch = () => {},
) {
  let content = "";
  let pending = "";
  let mode: "start" | "thinking" | "text" = "start";
  let reason = "";
  let done = false;
  let whole = false;
  let answerBytes = 0;
  const latest = new Map<number, number>();
  function account(text: string) {
    answerBytes += encoder.encode(text).length;
    if (answerBytes > MAX_ANSWER_BYTES) throw new ChatError();
    progress.chars += text.length;
  }
  let usage: AgentUsage | undefined;
  const extra: Json = Object.create(null);
  const calls = new Map<
    number,
    {
      id: string;
      name: string;
      args: string;
      emptyStart: boolean;
      extra: Json;
      fn: Json;
      time: number;
    }
  >();
  const send = (event: "text" | "thinking", text: string) => {
    if (!text) return;
    if (event === "text") content += text;
    emit({ event, data: { text } });
  };
  function append(text: string, flush = false) {
    pending += text;
    if (mode === "start") {
      if (!flush && "<think>".startsWith(pending.trimStart())) return;
      if (pending.trimStart().startsWith("<think>")) {
        mode = "thinking";
        pending = pending.trimStart().slice(7);
      } else mode = "text";
    }
    if (mode === "thinking") {
      const end = pending.indexOf("</think>");
      if (end < 0) {
        const n = flush ? pending.length : Math.max(0, pending.length - 7);
        const chunk = pending.slice(0, n);
        send("thinking", chunk);
        if (reasoning) extra.reasoning_content = str(extra.reasoning_content) + chunk;
        pending = pending.slice(n);
        return;
      }
      const chunk = pending.slice(0, end);
      send("thinking", chunk);
      if (reasoning) extra.reasoning_content = str(extra.reasoning_content) + chunk;
      pending = pending.slice(end + 8);
      mode = "text";
    }
    send("text", pending);
    pending = "";
  }
  for await (const frame of frames(response, touch)) {
    if (frame.trim() === "[DONE]") {
      done = true;
      break;
    }
    const data = obj(JSON.parse(frame));
    if (data.error) throw streamError(data, frame);
    if (data.usage) usage = tokenCounts(obj(data.usage));
    const choice = obj(Array.isArray(data.choices) ? data.choices[0] : null);
    if (choice.finish_reason) {
      const value = str(choice.finish_reason).toLowerCase();
      reason = value === "max_tokens" ? "length" : value === "safety" ? "content_filter" : value;
    }
    if (choice.message) whole = true;
    const {
      role: _role,
      content: raw,
      tool_calls: tools,
      reasoning_content,
      reasoning: summary,
      reasoning_details,
      ...rest
    } = obj(choice.message ?? choice.delta);
    Object.assign(extra, rest);
    for (const [key, v] of Object.entries({ reasoning_content, reasoning: summary, reasoning_details })) {
      if (v == null) continue;
      const text = parts(v);
      account(text);
      send("thinking", text);
      if (reasoning)
        extra[key] = Array.isArray(v)
          ? [...(Array.isArray(extra[key]) ? extra[key] : []), ...v]
          : typeof v === "string"
            ? str(extra[key]) + v
            : v;
    }
    const text = parts(raw);
    account(text);
    append(text);
    if (Array.isArray(tools))
      for (const [pos, item] of tools.entries()) {
        const { index, id, type: _type, function: f, ...fields } = obj(item);
        const { name, arguments: args, ...fn } = obj(f);
        const match = id ? [...calls.entries()].find(([, c]) => c.id === id)?.[0] : undefined;
        // Một số máy chủ đánh số 0 cho mọi lệnh. Mã mới kèm tên mở lệnh riêng, mảnh thiếu mã nối vào lệnh mới nhất.
        const source = count(index) ?? pos;
        const current = latest.get(source);
        const different = !!id && !!name && current !== undefined && calls.get(current)?.id !== id;
        let i = match ?? (different ? undefined : current);
        if (i === undefined) {
          i = source;
          while (calls.has(i)) i++;
          if (i >= AGENT_MAX_TOOLS) {
            i = 0;
            while (calls.has(i)) i++;
          }
        }
        if (i >= AGENT_MAX_TOOLS) throw new ChatError();
        if (match === undefined || current === undefined) latest.set(source, i);
        const previous = calls.get(i);
        const c = previous ?? {
          id: "",
          name: "",
          args: "",
          emptyStart: false,
          extra: Object.create(null),
          fn: Object.create(null),
          time: -Infinity,
        };
        const sameCall = !id || id === c.id;
        c.id = str(id) || c.id;
        if (name && name !== c.name) c.name += str(name);
        const delta = args == null ? "" : typeof args === "string" ? args : JSON.stringify(args);
        account(delta);
        // Khi chuyển luồng Claude sang Chat Completions, phần mở lệnh có thể mang input {}.
        // Chỉ bỏ đối tượng rỗng ở mảnh mở riêng, không sửa chuỗi JSON hỏng hay ghi đè đối số thật.
        if (!previous && !choice.message && c.id && c.name && delta.trim() === "{}") {
          c.emptyStart = true;
        } else if (c.emptyStart && delta.trim()) {
          c.emptyStart = false;
          if (!choice.message && sameCall && !name && delta.trimStart().startsWith("{")) {
            c.args = "";
            progress.replacedEmptyInput = true;
          }
        }
        c.args += delta;
        progress.chars += str(name).length;
        Object.assign(c.extra, fields);
        Object.assign(c.fn, fn);
        calls.set(i, c);
        if (c.name && Date.now() - c.time >= TOOL_PROGRESS_MS) {
          emit({ event: "tool", data: { index: i, name: c.name, chars: c.args.length } });
          c.time = Date.now();
        }
      }
  }
  append("", true);
  if (!done && !whole && !reason) throw new ChatError();
  if (!content && !calls.size && reason === "length") {
    const error = new ChatError();
    error.causeKind = "length";
    error.usage = usage;
    throw error;
  }
  if (!content && !calls.size) throw new ChatError(reason === "content_filter" ? "filtered" : "provider_failed");
  const tool_calls = [...calls]
    .sort(([a], [b]) => a - b)
    .map(([, c]) => ({
      ...c.extra,
      type: "function",
      id: c.id || "call_" + crypto.randomUUID(),
      function: { ...c.fn, name: c.name, arguments: c.args.trim() ? c.args : "{}" },
    }));
  const message = AssistantMessage.parse({
    ...extra,
    role: "assistant",
    content: content || null,
    ...(calls.size ? { tool_calls } : {}),
  });
  const finish: AgentDone["finish"] =
    reason === "length" ? "length" : calls.size ? "tool_calls" : reason === "content_filter" ? "filtered" : "stop";
  return { message, finish, usage };
}
