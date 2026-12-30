import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { AgentCall, AgentProbe, ProbeCheck } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client.ts";
import { agentTests } from "../src/db/schema/index.ts";
import { startProbe } from "../src/services/agent/probe.ts";
import { probeReserve } from "../src/services/agent/price.ts";
import { requireApp } from "../src/services/apps.ts";
import { auditHistory, newConnection } from "../src/services/connections.ts";
import { createTestApp } from "./helpers.ts";

const db = createDb(env.DB);
const context = { ...env, AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64() };
const actor = "editor@example.com";
const secret = crypto.randomUUID();
const price = { inputMicros: 126000, cachedMicros: 37800, outputMicros: 630000 };
let appId: string;
let input: AgentProbe;
beforeEach(async () => {
  appId = (await requireApp(db, await createTestApp())).id;
  const account = await newConnection(context, db, appId, actor, {
    provider: "vilao",
    label: "Thử",
    secret,
    reason: "Kiểm tra",
  });
  input = AgentProbe.parse({
    requestKey: crypto.randomUUID(),
    dailyMicros: 1000000,
    model: {
      providerAccountId: account.id,
      id: "sonnet",
      model: "claude-sonnet-5-6",
      name: "Claude",
      enabled: false,
      isDefault: false,
      vision: true,
      efforts: [],
      defaultEffort: null,
      contextTokens: 1000000,
      maxOutputTokens: 8192,
      price,
      ceilingCredits: 50000,
      evidence: "",
    },
  });
});
afterEach(() => vi.restoreAllMocks());

const call = (name: string, args: unknown, index = 0) => ({
  index,
  id: "toolu_" + index,
  type: "function",
  function: { name, arguments: args },
});
const scene = call("read_scene", '{"name":"intro"}');
const project = call("read_project", { part: "outline" }, 1);
const stream = (...chunks: object[]) => {
  const frames = chunks.map((delta) => ({ choices: [{ delta }] }));
  const end = {
    choices: [{ delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 3035, completion_tokens: 143 },
  };
  return new Response([...frames, end].map((x) => "data: " + JSON.stringify(x) + "\n\n").join("") + "data: [DONE]\n\n");
};
async function run(respond: (body: AgentCall) => Response) {
  const sent: AgentCall[] = [];
  const http = vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    const request = AgentCall.parse({ messages: body.messages, tools: body.tools, toolChoice: body.tool_choice });
    sent.push(request);
    if (sent.length === 1) return stream({ content: "1\n2" });
    return respond(request);
  });
  const ctx = createExecutionContext();
  const response = await startProbe(context, db, appId, actor, input, new AbortController().signal, ctx);
  const raw = await new Response(response).text();
  await waitOnExecutionContext(ctx);
  const checks = raw
    .trim()
    .split("\n\n")
    .map((v) => ProbeCheck.parse(JSON.parse(v.slice(6))));
  const record = await db.select().from(agentTests).where(eq(agentTests.id, input.requestKey)).get();
  expect(record).toMatchObject({ checks, reservedMicros: 0, costMicros: 473 * sent.length });
  expect(record?.finishedAt).toBeTruthy();
  for (const [url, init] of http.mock.calls) {
    expect(url).toBe("https://api.vilao.ai/v1/chat/completions");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      max_tokens: 2048,
      model: "claude-sonnet-5-6",
      stream: true,
    });
  }
  expect(http).toHaveBeenCalledTimes(sent.length);
  const audit = JSON.stringify(await auditHistory(db, appId));
  const visible = raw + audit + JSON.stringify(record);
  expect(visible).not.toMatch(/private-marker|read_scene|read_project|toolu_|data:image/);
  expect(visible).not.toContain(secret);
  return { sent, checks, audit, visible };
}

it("thử công cụ như ứng dụng, nhận đối số từng phần và trả kết quả theo đúng mã lệnh", async () => {
  expect(probeReserve(price)).toBe(14415);
  let title = "";
  const { sent, checks, visible } = await run(({ messages, tools }) => {
    const last = messages.at(-1)!;
    if (last.role === "tool") {
      title = last.content;
      return stream({ content: title });
    }
    if (tools.length === 2) return stream({ tool_calls: [project, scene] });
    if (!tools.length) return stream({ content: Array.isArray(last.content) ? "Đỏ" : "1" });
    if (messages[0]?.role !== "system" || !tools[0]?.function.parameters?.required)
      return stream({ content: "private-marker" });
    return stream(
      { tool_calls: [call("read_scene", {})] },
      { tool_calls: [{ index: 0, function: { arguments: '{"name":' } }] },
      { tool_calls: [{ index: 0, function: { arguments: '"intro"}' } }] },
    );
  });
  expect(checks.slice(1, 4)).toMatchObject([
    { status: "passed", calls: 2, note: expect.stringContaining("phần mở lệnh rỗng") },
    { status: "passed", calls: 1 },
    { status: "passed", calls: 1 },
  ]);
  expect(sent).toHaveLength(6);
  expect(sent[1]).toMatchObject({
    toolChoice: "auto",
    messages: [{ role: "system" }, { role: "user" }],
    tools: [{ function: { name: "read_scene", parameters: { required: ["name"], additionalProperties: false } } }],
  });
  expect(sent[2]!.messages.slice(-2)).toMatchObject([
    { role: "assistant", tool_calls: [{ id: "toolu_0", function: scene.function }] },
    { role: "tool", tool_call_id: "toolu_0", content: title },
  ]);
  expect(title.length).toBeGreaterThan(8);
  expect(JSON.stringify(sent[1])).not.toContain(title);
  expect(visible).not.toContain(title);
});

it.each([
  [{ content: 'private-marker {"name":"read_scene"}' }, /chỉ xuất hiện trong văn bản/],
  [{ content: "private-marker" }, /thiếu lệnh tool_calls/],
  [{ content: "private-marker", function_call: scene.function }, /kiểu cũ/],
  [{ content: "private-marker", refusal: "private-marker" }, /từ chối/],
  [{ tool_calls: [call("private-marker__read_scene", scene.function.arguments)] }, /tiền tố/],
  [{ tool_calls: [call("private-marker", "{}")] }, /sai tên/],
  [{ tool_calls: [scene, project] }, /số lượng/],
  [{ tool_calls: [call("read_scene", '{"name":')] }, /JSON/],
  [{ tool_calls: [call("read_scene", { name: "private-marker" })] }, /sai đối số/],
  [{ tool_calls: [call("read_scene", { name: "intro", extra: true })] }, /sai đối số/],
] as const)("dừng trước khi gửi kết quả và chỉ ghi loại lỗi %s", async (delta, expected) => {
  const { checks, sent, audit } = await run(() => stream(delta));
  expect(checks[1]).toMatchObject({ status: "failed", calls: 1, note: expect.stringMatching(expected) });
  expect(audit).toMatch(expected);
  expect(checks.slice(2).every((c) => c.status === "skipped" && !c.calls)).toBe(true);
  expect(sent).toHaveLength(2);
});

it("không duyệt nếu gọi lại công cụ dù đã chép kết quả", async () => {
  const { checks, sent } = await run(({ messages }) => {
    const last = messages.at(-1)!;
    return stream({ tool_calls: [scene], content: last.role === "tool" ? last.content : null });
  });
  expect(checks[1]).toMatchObject({ status: "failed", calls: 2, note: expect.stringMatching(/gọi lại/) });
  expect(sent).toHaveLength(3);
});

it("không tính lệnh sai đi kèm lệnh đúng là gọi lần lượt", async () => {
  const { checks } = await run(({ messages, tools }) => {
    const last = messages.at(-1)!;
    if (last.role === "tool") return stream({ content: last.content });
    if (tools.length === 2) return stream({ tool_calls: [scene, call("private-marker", "{}", 1)] });
    return tools.length ? stream({ tool_calls: [scene] }) : stream({ content: "Đỏ" });
  });
  expect(checks[2]).toMatchObject({ status: "failed", note: expect.stringMatching(/sai tên/) });
});
