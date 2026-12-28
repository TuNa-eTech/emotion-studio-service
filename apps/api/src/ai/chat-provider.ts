import type { AgentCall, AgentModelSettings, AgentEffort } from "@app-hub/contracts";
import { ChatError, providerError } from "./chat-stream.ts";

const MAX_ERROR_CHARS = 16 * 1024;
const SIMULATED_SILENCE_MS = 700_000;

export type Script = {
  text?: string;
  httpStatus?: number;
  refused?: "max_tokens" | "reasoning_effort";
  finish?: "length";
  toolCalls?: unknown[];
  usage?: unknown;
  delayMs?: number;
  failure?: "busy" | "broken" | "silence" | "no_usage";
};
function simulated(body: AgentCall, signal: AbortSignal, probe?: Script) {
  // Ảnh và lời nhắc sau kết quả công cụ cũng mang vai user nhưng vẫn thuộc lượt đang chạy.
  let i = -1;
  let afterTool = false;
  for (const [position, message] of body.messages.entries()) {
    if (message.role === "user") {
      if (!afterTool) i = position;
    } else {
      afterTool = message.role === "tool";
    }
  }
  const last = body.messages[i]?.content;
  const text = Array.isArray(last) ? last.map((p) => (p.type === "text" ? p.text : "")).join("\n") : last;
  const line = text?.split("\n").find((l) => l.startsWith("simulate:"));
  const index = body.messages.slice(i + 1).filter((m) => m.role === "assistant").length;
  const script: Script | undefined = line ? JSON.parse(line.slice(9))[index] : undefined;
  const read = !index && body.toolChoice === "auto" && body.tools.some((t) => t.function.name === "read_project");
  const step: Script =
    probe ??
    script ??
    (read
      ? { toolCalls: [{ function: { name: "read_project", arguments: "{}" } }] }
      : { text: "Tôi đã xem yêu cầu của bạn." });
  if (step.httpStatus && Number.isInteger(step.httpStatus) && step.httpStatus >= 300 && step.httpStatus <= 599)
    return Response.json({ error: { message: "private-marker " + (step.refused ?? "") } }, { status: step.httpStatus });
  if (step.failure === "busy") return new Response("", { status: 429, headers: { "retry-after": "2" } });
  return new Response(
    new ReadableStream({
      start(controller) {
        const send = (data: unknown) =>
          controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(data) + "\n\n"));
        if (step.failure !== "silence")
          send({ choices: [{ delta: { content: step.text, tool_calls: step.toolCalls } }] });
        const abort = () => {
          clearTimeout(timer);
          controller.error(new ChatError("closed"));
        };
        const timer = setTimeout(
          () => {
            signal.removeEventListener("abort", abort);
            if (step.failure === "broken") {
              controller.error(new ChatError());
              return;
            }
            send({
              choices: [{ delta: {}, finish_reason: step.finish ?? "stop" }],
              usage:
                step.failure === "no_usage" ? undefined : (step.usage ?? { prompt_tokens: 100, completion_tokens: 20 }),
            });
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
            controller.close();
          },
          step.failure === "silence" ? SIMULATED_SILENCE_MS : (step.delayMs ?? 1),
        );
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      },
    }),
  );
}
// Model có thể cắt giữa đối số khi hết token. Chỉ sửa bản gửi lại để ứng dụng vẫn nhận đúng phần bị cắt.
function historyArguments(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return value;
  } catch {
    return "{}";
  }
  return "{}";
}

/** Mỗi lần gọi đã giữ tiền chỉ được gửi đến đúng địa chỉ đã duyệt một lần. */
export async function chatProvider(
  m: AgentModelSettings & { effort: AgentEffort | null },
  url: string | null,
  key: string,
  limit: number,
  body: AgentCall,
  signal: AbortSignal,
  probe?: Script,
) {
  const { calling } = m;
  const messages = body.messages.map((msg) => {
    if (msg.role !== "assistant") return msg;
    const { reasoning: _r, reasoning_details: _d, reasoning_content: _c, ...rest } = msg;
    const history = calling.returnReasoning ? msg : rest;
    if (!msg.tool_calls) return history;
    return {
      ...history,
      tool_calls: msg.tool_calls.map((call) => ({
        ...call,
        function: { ...call.function, arguments: historyArguments(call.function.arguments) },
      })),
    };
  });
  const payload = {
    messages,
    model: m.model,
    stream: true,
    [calling.outputField]: limit,
    ...(body.tools.length ? { tools: body.tools, tool_choice: body.toolChoice } : {}),
    ...(calling.includeUsage ? { stream_options: { include_usage: true } } : {}),
    ...(calling.reasoningEffort && m.effort ? { reasoning_effort: m.effort } : {}),
  };
  if (!url && probe) {
    const status = new Map([
      ["wrong-key", 401],
      ["no-balance", 402],
      ["missing-model", 404],
      ["seller-error", 503],
    ]).get(m.model);
    if (status) probe = { httpStatus: status };
    if (m.model === "refuse-limit" && calling.outputField === "max_tokens")
      probe = { httpStatus: 400, refused: "max_tokens" };
    if (m.model === "refuse-effort" && payload.reasoning_effort)
      probe = { httpStatus: 422, refused: "reasoning_effort" };
    if (m.model === "short-answer")
      probe = { finish: "length", usage: { prompt_tokens: 100, completion_tokens: limit } };
    if (m.model === "no-stream")
      return Response.json({
        choices: [{ message: { content: probe.text, tool_calls: probe.toolCalls }, finish_reason: "stop" }],
        usage: probe.usage,
      });
    if (m.model === "no-usage") probe = { ...probe, failure: "no_usage" };
    if (m.model === "ignore-tools" && probe.toolCalls) probe = { text: "Không gọi", usage: probe.usage };
  }
  let response: Response;
  try {
    response = url
      ? await fetch(url + "/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify(payload),
          redirect: "manual",
          signal,
        })
      : simulated(body, signal, probe);
  } catch {
    const failure = new ChatError();
    failure.causeKind = "connection";
    throw failure;
  }
  if (!response.ok) {
    let detail = "";
    if ((response.status === 400 || response.status === 422) && response.body) {
      // Nếu bên bán cắt phần giải thích thì vẫn giữ mã HTTP để quyết toán đúng.
      try {
        const decoder = new TextDecoder();
        for await (const chunk of response.body) {
          detail += decoder.decode(chunk.subarray(0, MAX_ERROR_CHARS - detail.length), { stream: true });
          if (detail.length >= MAX_ERROR_CHARS) break;
        }
      } catch {
        detail = "";
      }
    }
    const error = providerError(response.status, detail, response.headers.get("retry-after"));
    error.httpStatus = response.status;
    if (!detail) throw error;
    const picture = messages.some(
      (msg) => Array.isArray(msg.content) && msg.content.some((p) => p.type === "image_url"),
    );
    if (picture && /\b(image_url|images?|pictures?|vision)\b/i.test(detail)) error.field = "image_url";
    else if (payload.tools && /\b(tools?|tool_choice|tool_calls?|function_call)\b/i.test(detail)) error.field = "tools";
    else if (payload.reasoning_effort && /\breasoning_effort\b/i.test(detail)) error.field = "reasoning_effort";
    else if (payload.stream_options && /\b(stream_options|include_usage)\b/i.test(detail))
      error.field = "stream_options";
    else if (new RegExp("\\b" + calling.outputField + "\\b", "i").test(detail)) error.field = calling.outputField;
    throw error;
  }
  return response;
}
