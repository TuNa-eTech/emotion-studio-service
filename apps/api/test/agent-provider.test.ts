import { inject, afterEach, expect, it, vi } from "vitest";
import { AgentCall, AgentCalling, AgentModelSettings } from "@app-hub/contracts";
import { chatProvider } from "../src/ai/chat-provider.ts";
import { normalizeChat } from "../src/ai/chat-stream.ts";

const url = "https://example.invalid/v1";
const model = AgentModelSettings.parse({
  id: "test",
  name: "Test",
  isDefault: true,
  enabled: true,
  model: "private-model",
  providerAccountId: crypto.randomUUID(),
  vision: false,
  contextTokens: 8192,
  maxOutputTokens: 4096,
  efforts: ["high"],
  defaultEffort: "high",
  ceilingCredits: 1000,
  evidence: "",
  price: { inputMicros: 1, cachedMicros: 0, outputMicros: 2 },
});
const assistant = {
  role: "assistant",
  content: "ok",
  reasoning: "r",
  reasoning_content: "rc",
  reasoning_details: [{ text: "d" }],
  extra_content: { signature: "signed" },
};
const body = AgentCall.parse({ messages: [assistant], tools: [{ type: "function", function: { name: "test" } }] });
const good = 'data: {"choices":[{"delta":{"content":"Chào"}}]}\n\ndata: [DONE]\n\n';
function transport(response: Response, strict = true) {
  const mock = vi.fn(async (_url: string, init: RequestInit) => {
    if (strict && init.redirect === "error") throw new TypeError("Unsupported redirect mode");
    return response;
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => vi.unstubAllGlobals());
function send(calling = AgentCalling.parse({}), request = body) {
  return chatProvider(
    { ...model, effort: "high", calling },
    url,
    "fixture",
    2500,
    request,
    new AbortController().signal,
  );
}
it.each([false, true])("gửi đúng cách gọi và đọc SSE, trả suy nghĩ %s", async (alternate) => {
  const mock = transport(new Response(good));
  const response = await send(
    AgentCalling.parse(
      alternate
        ? { outputField: "max_completion_tokens", includeUsage: false, returnReasoning: true, reasoningEffort: true }
        : {},
    ),
  );
  expect(mock).toHaveBeenCalledTimes(1);
  const [address, init] = mock.mock.calls[0]!;
  expect(address).toBe(url + "/chat/completions");
  expect(init).toMatchObject({
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json", Authorization: "Bearer fixture" },
  });
  expect(JSON.parse(String(init.body))).toEqual({
    model: model.model,
    stream: true,
    messages: [alternate ? assistant : { role: "assistant", content: "ok", extra_content: assistant.extra_content }],
    tools: body.tools,
    tool_choice: "auto",
    ...(alternate
      ? { max_completion_tokens: 2500, reasoning_effort: "high" }
      : { max_tokens: 2500, stream_options: { include_usage: true } }),
  });
  const result = await normalizeChat(response, false, () => {}, { chars: 0 });
  expect(result.message.content).toBe("Chào");
});
it.each([
  [302, "provider_failed", ""],
  [400, "context_too_long", "prompt is too long"],
  [400, "provider_failed", "other"],
  [401, "provider_failed", ""],
  [413, "context_too_long", ""],
  [429, "provider_busy", ""],
  [500, "provider_failed", ""],
] as const)("không gọi lại HTTP %i", async (status, code, text) => {
  const mock = transport(
    new Response(text, { status, headers: { location: "https://elsewhere.invalid", "retry-after": "2" } }),
  );
  await expect(send()).rejects.toMatchObject({ error: { code, ...(status === 429 ? { retryAfterMs: 2000 } : {}) } });
  expect(mock).toHaveBeenCalledTimes(1);
});
it("đọc ngày HTTP cho Retry-After", async () => {
  const now = Date.UTC(2026, 11, 28);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    transport(new Response(null, { status: 429, headers: { "Retry-After": new Date(now + 5000).toUTCString() } }));
    await expect(send()).rejects.toMatchObject({ error: { code: "provider_busy", retryAfterMs: 5000 } });
  } finally {
    clock.mockRestore();
  }
});
it.each([true, false])("chỉ sửa đối số hỏng khi gửi lịch sử, trả suy nghĩ %s", async (returnReasoning) => {
  const mock = transport(new Response(good), false);
  const args = ['{"a":', "[]", "null", '"test"', "1", "true", ' {"x":1} '];
  const tool_calls = args.map((value, i) => ({
    id: String(i),
    type: "function",
    function: { name: "run", arguments: value },
    extra_content: { signature: "a" },
  }));
  const request = AgentCall.parse({
    messages: [
      { ...assistant, tool_calls },
      ...tool_calls.map((t) => ({ role: "tool", tool_call_id: t.id, content: "ok" })),
    ],
  });
  await send(AgentCalling.parse({ returnReasoning }), request);
  const sent = JSON.parse(String(mock.mock.calls[0]![1].body));
  expect(sent.messages[0].tool_calls).toEqual(
    tool_calls.map((t, i) => ({ ...t, function: { ...t.function, arguments: i === 6 ? args[i] : "{}" } })),
  );
  expect(request.messages[0]).toMatchObject({ tool_calls });
});
it("Worker gọi máy chủ HTTP cục bộ, dừng kết nối khi ứng dụng rời đi", async () => {
  const server = inject("agentServer");
  const ctrl = new AbortController();
  const call = (path: string) =>
    chatProvider({ ...model, effort: null }, server + "/" + path, "fixture", 256, body, ctrl.signal);
  await expect(call("redirect")).rejects.toMatchObject({ error: { code: "provider_failed" } });
  await expect(call("busy")).rejects.toMatchObject({ error: { code: "provider_busy", retryAfterMs: 3000 } });
  const progress = { chars: 0 };
  expect((await normalizeChat(await call("slow"), false, () => {}, progress)).message.content).toBe("Đã nhận");
  const partial = { chars: 0 };
  await expect(normalizeChat(await call("cut"), false, () => {}, partial)).rejects.toThrow();
  expect(partial.chars).toBeGreaterThan(0);
  await expect(normalizeChat(await call("abort"), false, () => ctrl.abort(), { chars: 0 })).rejects.toThrow();
  await vi.waitFor(async () => expect(await (await fetch(server + "/closed")).text()).toBe("true"));
});

it.each([
  [400, "max_tokens"],
  [422, "stream_options"],
  [400, "reasoning_effort"],
  [422, "tools"],
  [400, "max_completion_tokens"],
  [422, "image_url"],
] as const)("chỉ nhận tên trường đã gửi từ HTTP %i (%s)", async (status, field) => {
  transport(new Response("private-marker rejected " + field, { status }));
  const request =
    field === "image_url"
      ? AgentCall.parse({
          messages: [
            { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }] },
          ],
        })
      : body;
  const error = await send(
    AgentCalling.parse({
      reasoningEffort: true,
      outputField: field === "max_completion_tokens" ? field : "max_tokens",
    }),
    request,
  ).catch((e) => e);
  expect(error).toMatchObject({ httpStatus: status, field, error: { code: "provider_failed" } });
  expect(JSON.stringify(error)).not.toContain("private-marker");
  expect(error.error).not.toHaveProperty("httpStatus");
});

it("không suy đoán trường bị từ chối khi không gửi trường đó", async () => {
  transport(new Response("max_completion_tokens reasoning_effort stream_options image_url tools", { status: 422 }));
  const err = await send(
    AgentCalling.parse({ includeUsage: false }),
    AgentCall.parse({ messages: [{ role: "user", content: "ok" }] }),
  ).catch((e) => e);
  expect(err.httpStatus).toBe(422);
  expect(err.field).toBeUndefined();
});
it("mất kết nối không chuyển nội dung lỗi mạng cho quản trị", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("private-marker");
  });
  const err = await send().catch((e) => e);
  expect(err.causeKind).toBe("connection");
  expect(JSON.stringify(err)).not.toContain("private-marker");
});

it("giữ kịch bản qua ảnh và lời nhắc sau công cụ, bỏ kịch bản khi người dùng gửi tin mới", async () => {
  const names = ["read_project", "look"];
  const steps = names.map((name) => ({ toolCalls: [{ function: { name, arguments: "{}" } }] }));
  const request = AgentCall.parse({
    messages: [{ role: "user", content: "simulate:" + JSON.stringify([...steps, { text: "Xong" }, { text: "Cũ" }]) }],
    tools: names.map((name) => ({ type: "function", function: { name } })),
  });
  async function next() {
    const response = await chatProvider(
      { ...model, vision: true, effort: null }, null, "", 256, request, new AbortController().signal,
    );
    const { message } = await normalizeChat(response, false, () => {}, { chars: 0 });
    request.messages.push(message);
    return message;
  }
  for (const name of names) {
    const tool = (await next()).tool_calls?.[0];
    expect(tool?.function.name).toBe(name);
    request.messages.push({ role: "tool", tool_call_id: tool!.id, content: "{}" });
    if (name === "read_project") {
      request.messages.push({
        role: "user",
        content: [{ type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }],
      });
      request.messages.push({ role: "user", content: "Kiểm tra lại ảnh." });
    }
  }
  expect((await next()).content).toBe("Xong");
  request.messages.push({ role: "user", content: "Tin mới" });
  expect((await next()).tool_calls?.[0]?.function.name).toBe("read_project");
});
