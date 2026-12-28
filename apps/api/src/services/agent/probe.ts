import { encode } from "jpeg-js";
import {
  providerStatusNote,
  AgentEffort,
  callingKey,
  providerInfo,
  type AgentProbe,
  type ProbeCheck,
  type AgentCall,
} from "@app-hub/contracts";
import { eq, sql } from "drizzle-orm";
import { chatProvider, type Script } from "../../ai/chat-provider.ts";
import { normalizeChat, ChatError } from "../../ai/chat-stream.ts";
import type { Db } from "../../db/client.ts";
import { agentTests, studioAudit } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation } from "../../lib/errors.ts";
import { local, requireConnection, loadCredential } from "../connections.ts";
import { guard, stale } from "../ledger.ts";
import { published, currentVersion } from "../studio-versions.ts";
import { probeReserve, PROBE_LIMIT, PROBE_CALLS, estimateInput, micros, units, CHARS_PER_TOKEN } from "./price.ts";
import { withinDay, TEST_MS } from "./daily.ts";

const CALL_MS = 60_000;
const PING_MS = 4_000;

const prefix = "Dữ liệu mẫu để kiểm tra bộ nhớ đệm. ".repeat(220);
const tool = (name: string) => ({
  type: "function" as const,
  function: {
    name,
    description: "Lấy mã kiểm tra",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
});
const tools = [tool("read_code")];
const pair = [...tools, tool("read_label")];
const text = (content: string, offered: AgentCall["tools"] = []): AgentCall => ({
  messages: [{ role: "user", content }],
  tools: offered,
  toolChoice: "auto",
});
const invocation = (name: string) => ({ function: { name, arguments: "{}" } });
const valid = (value: string) => {
  try {
    const args = JSON.parse(value);
    return !!args && typeof args === "object" && !Array.isArray(args) && !Object.keys(args).length;
  } catch {
    return false;
  }
};
function picture(): AgentCall {
  const data = Buffer.alloc(64 * 64 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255;
    data[i + 3] = 255;
  }
  const url = "data:image/jpeg;base64," + encode({ data, width: 64, height: 64 }).data.toString("base64");
  return {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "Ảnh có màu gì? Trả lời bằng một từ tiếng Việt." },
          { type: "image_url", image_url: { url } },
        ],
      },
    ],
    tools: [],
    toolChoice: "none",
  };
}
const empty = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  estimated: false,
  costMicros: 0,
  calls: 0,
  firstMs: null,
  ms: 0,
};

const fieldNotes = {
  max_tokens: "Nhà cung cấp không nhận max_tokens. Đổi ô Giới hạn đầu ra sang max_completion_tokens.",
  max_completion_tokens: "Nhà cung cấp không nhận max_completion_tokens. Đổi ô Giới hạn đầu ra sang max_tokens.",
  stream_options: "Tắt Yêu cầu số token khi trả lời từng phần trong Nâng cao rồi thử lại.",
  reasoning_effort: "Mức suy nghĩ bị từ chối. Bỏ mức này hoặc tắt Gửi mức suy nghĩ trong Nâng cao.",
  tools: "Model không nhận công cụ. Chọn Model tại nhà cung cấp có hỗ trợ công cụ.",
  image_url: "Model không nhận ảnh. Tắt Xem được ảnh hoặc chọn model khác.",
};
function probeAdvice(error: unknown) {
  if (error instanceof ChatError) {
    if (error.field) return fieldNotes[error.field];
    if (error.httpStatus) return providerStatusNote(error.httpStatus);
    if (error.causeKind === "connection") return "Không kết nối được. Kiểm tra mạng và địa chỉ trong Kết nối.";
    if (error.causeKind === "length")
      return "Model đã dùng hết 2.048 token đầu ra. Giảm mức suy nghĩ hoặc chọn model khác.";
    if (error.error.code === "provider_timeout") return "Quá thời gian chờ. Thử lại hoặc chọn model trả lời nhanh hơn.";
    if (error.error.code === "provider_busy") return providerStatusNote(429);
  }
  return "Câu trả lời không đúng định dạng. Kiểm tra kết nối có hỗ trợ trò chuyện tương thích OpenAI.";
}

/** Giữ trước ngân sách toàn bài và nhận khóa một lần, trước bất kỳ lần gọi tính phí nào. */
export async function startProbe(
  env: Env,
  db: Db,
  appId: string,
  actor: string,
  input: AgentProbe,
  requestSignal: AbortSignal,
  ctx: Pick<ExecutionContext, "waitUntil">,
) {
  const cancel = new AbortController();
  const signal = AbortSignal.any([requestSignal, cancel.signal]);
  const { model: m, requestKey: id } = input;
  const account = await requireConnection(env, db, appId, m.providerAccountId);
  const provider = account.provider;
  if (!account.enabled || provider === "runway" || (provider === "simulated" && !local(env)))
    throw new AppError("invalid_state", "Chọn kết nối trò chuyện đang bật");
  if (!m.price.inputMicros || !m.price.outputMicros)
    throw new AppError("invalid_state", "Nhập giá đầu vào và đầu ra trước khi thử");
  const url = provider === "custom" ? account.baseUrl : providerInfo[provider].baseUrl;
  if (provider !== "simulated" && !url) throw new AppError("invalid_state", "Kiểm tra địa chỉ kết nối");
  const secret = await loadCredential(env, db, { appId, providerAccountId: account.id, provider });
  const version = await published(db, appId, "agent");
  const limit =
    version?.settings.scope === "agent"
      ? Math.min(input.dailyMicros, version.settings.value.dailyMicros)
      : input.dailyMicros;
  const price = { agent: m };
  const reservedMicros = probeReserve(m.price);
  const lowest = m.calling.reasoningEffort ? (AgentEffort.options.find((e) => m.efforts.includes(e)) ?? null) : null;
  try {
    await db.batch([
      guard(
        db,
        sql`${currentVersion(appId, "agent", version?.id ?? null)} AND ${withinDay(appId, reservedMicros, limit)} AND exists(select 1 from provider_accounts where id=${account.id} and revision=${account.revision} and enabled=1)`,
      ),
      db.insert(agentTests).values({
        id,
        actor,
        appId,
        provider,
        providerAccountId: account.id,
        model: m.model,
        mapping: callingKey(m.calling),
        reservedMicros,
        checks: [],
      }),
      db.insert(studioAudit).values({
        appId,
        actor,
        action: "agent.test",
        subject: [account.label, m.model, callingKey(m.calling)].join(" · "),
        reason: "Chạy thử Emotion · " + id,
      }),
    ]);
  } catch (e) {
    if (isUniqueViolation(e)) throw new AppError("request_key_conflict", "Đã nhận lượt thử này");
    if (stale(e)) throw new AppError("service_paused", "Kiểm tra ngân sách ngày và kết nối trước khi thử");
    throw e;
  }
  const checks: ProbeCheck[] = [];
  const deadline = Date.now() + TEST_MS;
  let count = 0;
  let stopped = false;
  let current: ProbeCheck;
  let initialCost = 0;
  let missing = false;
  const sent = async (body: AgentCall, fixture: Script, effort: AgentEffort | null = lowest) => {
    if (signal.aborted || Date.now() >= deadline || count >= PROBE_CALLS) throw new ChatError("provider_timeout");
    count++;
    current.calls++;
    const start = Date.now();
    const ctrl = new AbortController();
    const abort = () => ctrl.abort();
    const timer = setTimeout(abort, Math.min(CALL_MS, deadline - start));
    signal.addEventListener("abort", abort, { once: true });
    const progress = { chars: 0 };
    let firstAt: number | undefined;
    let refused = false;
    let usage;
    try {
      const response = await chatProvider({ ...m, effort }, url, secret, PROBE_LIMIT, body, ctrl.signal, {
        usage: { prompt_tokens: 100, completion_tokens: 12 },
        ...fixture,
      });
      const answer = await normalizeChat(
        response,
        m.calling.returnReasoning,
        () => {
          firstAt ??= Date.now();
          current.firstMs ??= firstAt - start;
        },
        progress,
      );
      usage = answer.usage;
      if (answer.finish === "length") {
        const error = new ChatError();
        error.causeKind = "length";
        throw error;
      }
      return { ...answer, streamed: firstAt !== undefined && firstAt < Date.now() };
    } catch (e) {
      if (e instanceof ChatError) {
        refused = e.httpStatus !== undefined && e.httpStatus >= 400 && e.httpStatus < 500;
        usage ??= e.usage;
      }
      if (ctrl.signal.aborted) throw new ChatError("provider_timeout");
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      const u = refused
        ? { inputTokens: 0, outputTokens: 0, cachedTokens: 0, estimated: false }
        : (usage ?? {
            inputTokens: estimateInput(body, m.vision),
            outputTokens: Math.ceil(progress.chars / CHARS_PER_TOKEN),
            cachedTokens: 0,
            estimated: true,
          });
      if (u.estimated) missing = true;
      current.estimated ||= u.estimated;
      current.inputTokens += u.inputTokens;
      current.cachedTokens += u.cachedTokens;
      current.outputTokens += u.outputTokens;
      current.costMicros += micros(units(price, u));
    }
  };
  type Result = [ProbeCheck["status"], string];
  const run = async (emit: (c: ProbeCheck) => void) => {
    const check = async (name: string, work: () => Promise<Result>, required = false) => {
      const start = Date.now();
      current = { ...empty, name, status: "skipped", note: "Bỏ qua vì bước trước chưa đạt." };
      if (!stopped)
        try {
          [current.status, current.note] = await work();
        } catch (error) {
          current.status = "failed";
          current.note = probeAdvice(error);
        }
      if ((required && current.status === "failed") || signal.aborted || Date.now() >= deadline) stopped = true;
      current.ms = Date.now() - start;
      checks.push(current);
      await db
        .update(agentTests)
        .set({ checks: [...checks], costMicros: checks.reduce((n, c) => n + c.costMicros, 0) })
        .where(eq(agentTests.id, id));
      emit(current);
    };
    const first = text(prefix + "\nĐếm từ 1 đến 60, viết đủ từng số trên một dòng riêng.");
    await check(
      "Trả lời từng phần",
      async () => {
        const a = await sent(first, {
          text: "1\n2\n3",
          delayMs: 10,
          usage: { prompt_tokens: 2100, completion_tokens: 12 },
        });
        initialCost = current.costMicros;
        return a.streamed
          ? ["passed", "Nhận được phần đầu trước khi kết thúc."]
          : ["warning", "Chỉ nhận một lần, hãy kiểm tra chế độ trả lời từng phần."];
      },
      true,
    );
    await check(
      "Dùng kết quả công cụ",
      async () => {
        const body = text("Gọi read_code một lần, sau đó chép chính xác mã nhận được.", tools);
        const a = await sent(body, { toolCalls: [invocation("read_code")] });
        const t = a.message.tool_calls?.[0];
        if (!t || a.message.tool_calls?.length !== 1 || t.function.name !== "read_code" || !valid(t.function.arguments))
          return ["failed", "Không gọi đúng công cụ, hãy chọn model hỗ trợ công cụ."];
        const word = crypto.randomUUID().slice(0, 12);
        const b = await sent(
          { ...body, messages: [...body.messages, a.message, { role: "tool", tool_call_id: t.id, content: word }] },
          { text: m.model === "wrong-result" ? "sai" : word },
        );
        return b.message.content?.includes(word)
          ? ["passed", "Model đã dùng đúng mã từ công cụ."]
          : ["failed", "Model bỏ qua kết quả, hãy kiểm tra cách gửi lịch sử."];
      },
      true,
    );
    await check("Hai công cụ", async () => {
      const a = await sent(text("Gọi cả read_code và read_label trong cùng câu trả lời.", pair), {
        toolCalls: pair.slice(0, m.model === "serial" ? 1 : 2).map((t) => invocation(t.function.name)),
      });
      const matched = pair.filter((t) =>
        a.message.tool_calls?.some((x) => x.function.name === t.function.name && valid(x.function.arguments)),
      ).length;
      if (!matched) return ["failed", "Không gọi đúng công cụ nào, hãy kiểm tra hỗ trợ công cụ."];
      return matched === pair.length
        ? ["passed", "Gọi được cả hai công cụ cùng lúc."]
        : ["warning", "Model có thể cần gọi lần lượt từng công cụ."];
    });
    await check("Nhận biết ảnh", async () => {
      if (!m.vision) return ["skipped", "Chưa bật xem ảnh."];
      const a = await sent(picture(), { text: m.model === "blind" ? "xanh" : "Đỏ" });
      return /^(?:màu )?(?:đỏ|red)[.!]?$/i.test(a.message.content?.trim() ?? "")
        ? ["passed", "Nhận đúng ảnh màu đỏ."]
        : ["failed", "Nhận sai màu, hãy tắt xem ảnh hoặc đổi model."];
    });
    await check("Số token và bộ nhớ đệm", async () => {
      const a = await sent(first, {
        text: "Đã nhận",
        usage: { prompt_tokens: 2100, prompt_cache_hit_tokens: 2000, completion_tokens: 12 },
      });
      if (missing || !a.usage) return ["warning", "Thiếu số token, phí sẽ được ước tính."];
      return a.usage.cachedTokens
        ? [
            "passed",
            current.costMicros < initialCost
              ? "Lần lặp lại rẻ hơn nhờ bộ nhớ đệm."
              : "Có dùng bộ nhớ đệm nhưng lần lặp lại không rẻ hơn.",
          ]
        : ["warning", "Chưa thấy token dùng lại, hãy kiểm tra giá bộ nhớ đệm."];
    });
    if (m.calling.reasoningEffort && m.efforts.length)
      for (const level of m.efforts)
        await check("Suy nghĩ · " + { low: "Thấp", medium: "Vừa", high: "Cao" }[level], async () => {
          await sent(
            text("Trả lời OK."),
            m.model === "no-effort" ? { httpStatus: 422, refused: "reasoning_effort" } : { text: "OK" },
            level,
          );
          return ["passed", "Nhà cung cấp nhận mức này."];
        });
    else await check("Mức suy nghĩ", async () => ["skipped", "Chưa gửi mức suy nghĩ."]);
    const labels = { passed: "đạt", failed: "lỗi", warning: "lưu ý", skipped: "bỏ qua" };
    const summary = checks
      .map(
        (c) =>
          c.name +
          " (" +
          labels[c.status] +
          ") " +
          c.inputTokens +
          " vào, " +
          c.cachedTokens +
          " dùng lại, " +
          c.outputTokens +
          " ra",
      )
      .join(" · ");
    await db.batch([
      db.update(agentTests).set({ finishedAt: new Date(), reservedMicros: 0 }).where(eq(agentTests.id, id)),
      db.insert(studioAudit).values({
        appId,
        actor,
        action: "agent.result",
        subject: [account.label, m.model, callingKey(m.calling), id].join(" · "),
        reason: summary,
      }),
    ]);
  };
  return new ReadableStream<Uint8Array>({
    start(out) {
      const encoder = new TextEncoder();
      const send = (value: unknown) => out.enqueue(encoder.encode("data: " + JSON.stringify(value) + "\n\n"));
      const timer = setInterval(() => {
        if (!signal.aborted) send(null);
      }, PING_MS);
      ctx.waitUntil(
        run((c) => {
          if (!signal.aborted) send(c);
        })
          .then(
            () => {
              if (!cancel.signal.aborted) out.close();
            },
            () => out.error(new Error("Chưa ghi được kết quả thử")),
          )
          .finally(() => clearInterval(timer)),
      );
    },
    cancel() {
      cancel.abort();
    },
  });
}
