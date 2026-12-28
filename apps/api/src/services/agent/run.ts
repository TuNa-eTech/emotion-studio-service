import { CHARS_PER_TOKEN } from "./price.ts";
import type { AgentCall, AgentEvent, AgentFailure } from "@app-hub/contracts";
import { ChatError, normalizeChat } from "../../ai/chat-stream.ts";
import { chatProvider } from "../../ai/chat-provider.ts";
import type { Db } from "../../db/client.ts";
import { type admitCall, closeCall, stopping } from "./turns.ts";

const PING_MS = 4_000;
const IDLE_MS = 150_000;
const CALL_MS = 10 * 60 * 1000;
const TIMEOUT_CHECK_MS = 1_000;
const TURN_CHECK_MS = 10_000;

/** Tách phần ghi nhận chi phí khỏi kết nối để vẫn quyết toán được khi ứng dụng dừng giữa chừng. */
export function streamCall(
  db: Db,
  call: Awaited<ReturnType<typeof admitCall>>,
  body: AgentCall,
  signal: AbortSignal,
  ctx: Pick<ExecutionContext, "waitUntil">,
) {
  const { s, limit, estimate, id, key, url, secret } = call;
  const controller = new AbortController();
  const encoder = new TextEncoder();
  let disconnected = false;
  const disconnect = () => {
    disconnected = true;
    controller.abort(new ChatError("closed"));
  };
  return new ReadableStream<Uint8Array>({
    start(out) {
      const write = (text: string) => {
        if (!disconnected) out.enqueue(encoder.encode(text));
      };
      const emit = ({ event, data }: AgentEvent) =>
        write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n");
      const ping = () => write(": ping\n\n");
      ping();
      signal.addEventListener("abort", disconnect, { once: true });
      if (signal.aborted) disconnect();
      async function run() {
        let started = false;
        const progress = { chars: 0 };
        let last = Date.now();
        let failure: AgentFailure | undefined;
        let result: Awaited<ReturnType<typeof normalizeChat>> | undefined;
        let httpStatus: number | undefined;
        let requestId: string | undefined;
        const start = last;
        const tick = setInterval(ping, PING_MS);
        const timeout = setInterval(() => {
          if (Date.now() - last >= IDLE_MS || Date.now() - start >= CALL_MS)
            controller.abort(new ChatError("provider_timeout"));
        }, TIMEOUT_CHECK_MS);
        const check = setInterval(() => {
          void stopping(db, id)
            .then((stop) => {
              if (stop) controller.abort(new ChatError("closed"));
            })
            .catch(() => controller.abort(new ChatError()));
        }, TURN_CHECK_MS);
        try {
          controller.signal.throwIfAborted();
          started = true;
          const response = await chatProvider(s.agent, url, secret, limit, body, controller.signal);
          httpStatus = response.status;
          const rid = response.headers.get("x-request-id");
          if (rid && /^[a-zA-Z0-9_.:-]{1,128}$/.test(rid)) requestId = rid;
          result = await normalizeChat(response, s.agent.calling.returnReasoning, emit, progress, () => {
            last = Date.now();
          });
        } catch (e) {
          if (e instanceof ChatError) httpStatus ??= e.httpStatus;
          const error = controller.signal.reason ?? e;
          failure = (error instanceof ChatError ? error : new ChatError()).error;
        } finally {
          clearInterval(timeout);
          clearInterval(check);
        }
        try {
          const refused = httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500;
          const billed = !refused && (!!result || (started && disconnected) || progress.chars > 0);
          const usage = result?.usage ?? {
            inputTokens: started && !refused ? estimate.inputTokens : 0,
            cachedTokens: started && !refused ? estimate.cachedTokens : 0,
            outputTokens: Math.ceil(progress.chars / CHARS_PER_TOKEN),
            estimated: !refused,
          };
          const free = !started || refused;
          const turn = await closeCall(db, id, key, s, usage, billed, failure?.code, requestId, free, httpStatus);
          if (result) emit({ event: "done", data: { ...result, usage, turn } });
          else emit({ event: "error", data: { error: failure!, billed, turn } });
        } finally {
          clearInterval(tick);
          signal.removeEventListener("abort", disconnect);
          if (!disconnected) out.close();
        }
      }
      ctx.waitUntil(run().catch(() => console.error("Không thể ghi kết quả Emotion")));
    },
    cancel: disconnect,
  });
}
