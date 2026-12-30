import { it, expect } from "vitest";
import { AgentCall, type AgentEvent } from "@app-hub/contracts";
import { normalizeChat, providerError } from "../src/ai/chat-stream.ts";

const frame = (value: unknown) => "data:" + JSON.stringify(value) + "\r\n\r\n";
const delta = (v: unknown, finish_reason?: string) => frame({ choices: [{ delta: v, finish_reason }] });
const done = "data: [DONE]\n\n";
const tool = (f: unknown) => delta({ tool_calls: [{ function: f, extra_content: { signature: "abc" } }] });
const usage = { prompt_tokens: 24, completion_tokens: 10 };
const cases: [string, string, unknown][] = [
  [
    "JSON",
    JSON.stringify({ choices: [{ message: { role: "assistant", content: "Chào", extra_content: { a: true } } }] }),
    { message: { content: "Chào", extra_content: { a: true } }, finish: "stop" },
  ],
  [
    "nhiều dòng",
    ': bình luận\r\n\r\ndata: {"choices":\r\ndata:[{"delta":{"content":"Đẹp"}}]}\r\n\r\n' + done,
    { message: { content: "Đẹp" } },
  ],
  [
    "mảng",
    delta({ content: [{ type: "text", text: "A" }, { text: "B" }] }, "length"),
    { message: { content: "AB" }, finish: "length" },
  ],
  ["thiếu DONE", delta({ content: "A" }, "stop"), { finish: "stop", usage: undefined }],
  [
    "suy nghĩ",
    delta({ content: "<th" }) + delta({ content: "ink>thử</thi" }) + delta({ content: "nk>Kết quả" }) + done,
    { message: { reasoning_content: "thử", content: "Kết quả" } },
  ],
  [
    "chi tiết",
    delta({ reasoning_content: "a", reasoning: "b", reasoning_details: [{ text: "c" }], content: "d" }) + done,
    { message: { reasoning_content: "a", reasoning: "b", reasoning_details: [{ text: "c" }] } },
  ],
  [
    "ghép lệnh",
    tool({ name: "test", arguments: "{" }) + tool({ name: "test", arguments: "}" }) + delta({}, "stop") + done,
    {
      finish: "tool_calls",
      message: {
        tool_calls: [
          { id: expect.any(String), function: { name: "test", arguments: "{}" }, extra_content: { signature: "abc" } },
        ],
      },
    },
  ],
  [
    "nhiều lệnh",
    delta({
      tool_calls: [{ function: { name: "a", arguments: { k: 1 } } }, { function: { name: "b", arguments: "" } }],
    }) + done,
    { message: { tool_calls: [{ function: { arguments: '{"k":1}' } }, { function: { arguments: "{}" } }] } },
  ],
  ...[
    { prompt_tokens_details: { cached_tokens: 12 } },
    { prompt_cache_hit_tokens: 12 },
    { cache_read_input_tokens: 12 },
  ].map((cache, i): [string, string, unknown] => [
    "cache " + i,
    frame({ usage, choices: [{ delta: { content: "OK" } }] }) + frame({ usage: { ...usage, ...cache } }) + done,
    { usage: { cachedTokens: 12, inputTokens: 24, outputTokens: 10, estimated: false } },
  ]),
  ["HTML", "<html>bad</html>", null],
  ["lỗi JSON", '{"error":{"message":"private"}}', null],
  ["lỗi sau nội dung", delta({ content: "a" }) + frame({ error: { message: "private" } }), null],
  ["đứt giữa chừng", delta({ content: "a" }), null],
  ["quá nhiều công cụ", delta({ tool_calls: Array(33).fill({ function: { name: "a" } }) }) + done, null],
];
function parse(raw: string, bytes: boolean, reasoning = true) {
  const data = new TextEncoder().encode(raw);
  const response = new Response(
    new ReadableStream({
      start(out) {
        if (bytes) for (const b of data) out.enqueue(Uint8Array.of(b));
        else out.enqueue(data);
        out.close();
      },
    }),
  );
  const events: AgentEvent[] = [];
  return normalizeChat(response, reasoning, (e) => events.push(e), { chars: 0 }).then((answer) => ({ answer, events }));
}
it.each(cases)("%s, cả khối và từng byte", async (_, raw, expected) => {
  for (const bytes of [false, true]) {
    if (!expected) await expect(parse(raw, bytes)).rejects.toThrow();
    else expect((await parse(raw, bytes)).answer).toMatchObject(expected);
  }
});
it("ẩn suy nghĩ trong lịch sử, vẫn gửi tiến độ và giới hạn kích thước", async () => {
  const { answer, events } = await parse(delta({ reasoning: "nghĩ", content: "x" }) + done, true, false);
  expect(answer.message).toEqual({ role: "assistant", content: "x" });
  expect(events[0]).toEqual({ event: "thinking", data: { text: "nghĩ" } });
  await expect(parse("a".repeat(2097153), false)).rejects.toThrow();
});
it("mã lỗi sạch, thời gian chờ", () => {
  for (const status of [429, 503, 529])
    expect(providerError(status, "private", "2").error).toMatchObject({ code: "provider_busy", retryAfterMs: 2000 });
  expect(providerError(400, "context_length_exceeded").error.code).toBe("context_too_long");
  expect(providerError(400, "private").error.code).toBe("provider_failed");
});
it("kiểm tra giới hạn, hình và kết quả lệnh", () => {
  const m = { role: "user", content: "a" };
  const img = { type: "image_url", image_url: { url: "data:image/jpeg;base64,YQ==" } };
  for (const body of [
    { messages: [m], model: "x" },
    { messages: Array(601).fill(m) },
    { messages: [{ ...m, content: Array(25).fill(img) }] },
    { messages: [{ ...m, content: [{ ...img, image_url: { url: "https://example.com/" } }] }] },
    { messages: [{ role: "tool", tool_call_id: "1", content: "x" }] },
    {
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "1", type: "function", function: { name: "t", arguments: "{}" } }],
        },
        m,
      ],
    },
  ])
    expect(AgentCall.safeParse(body).success).toBe(false);
});

it("20.000 sự kiện ngắn không tính vỏ SSE vào câu trả lời", async () => {
  const event = frame({ id: "x".repeat(160), choices: [{ delta: { content: "a" } }] });
  const { answer } = await parse(event.repeat(20_000) + done, false);
  expect(answer.message.content?.length).toBe(20_000);
});
it("giới hạn chung theo byte UTF-8 cho văn bản, suy nghĩ và đối số", async () => {
  const text = "ế".repeat(240_000);
  await expect(
    parse(
      delta({ content: text }) + delta({ reasoning: text }) + tool({ name: "x", arguments: text }) + done,
      false,
      false,
    ),
  ).rejects.toThrow();
});
it("từ chối một sự kiện quá lớn dù chưa có kết thúc", async () => {
  await expect(parse("data:" + "x".repeat(2 * 1024 * 1024), false)).rejects.toThrow();
});
it("ghép đối số sau phần mở lệnh rỗng, kể cả khi hai lệnh đan xen", async () => {
  const start = (index: number, args: unknown) =>
    delta({ tool_calls: [{ id: "toolu_" + index, index, function: { name: "read", arguments: args } }] });
  const piece = (index: number, args: string) => delta({ tool_calls: [{ index, function: { arguments: args } }] });
  const raw =
    start(0, {}) +
    start(1, "{}") +
    start(2, "{}") +
    piece(0, "") +
    piece(1, '{"b":') +
    piece(0, '{"a":') +
    piece(1, "2}") +
    piece(0, "1}") +
    done;
  for (const bytes of [false, true]) {
    expect((await parse(raw, bytes)).answer.message.tool_calls?.map((t) => t.function.arguments)).toEqual([
      '{"a":1}',
      '{"b":2}',
      "{}",
    ]);
  }
});
it("không vứt bỏ đối số thực hoặc tự sửa hai đối tượng nối liền trong cùng một mảnh", async () => {
  const start = (args: string) =>
    delta({ tool_calls: [{ id: "toolu_0", index: 0, function: { name: "edit", arguments: args } }] });
  const piece = (args: string) => delta({ tool_calls: [{ index: 0, function: { arguments: args } }] });
  for (const raw of [
    start('{}{"b":2}'),
    start('{"a":1}') + piece('{"b":2}'),
    start("{") + piece("}") + piece('{"b":2}'),
  ]) {
    const { answer } = await parse(raw + done, true);
    expect(() => JSON.parse(answer.message.tool_calls![0]!.function.arguments)).toThrow();
  }
});
it("nhiều lệnh dùng chung chỉ số 0, phần sau không có mã", async () => {
  const chunk = (id: string | undefined, name: string | undefined, args: string) =>
    delta({ tool_calls: [{ id, index: 0, function: { name, arguments: args } }] });
  const raw =
    chunk("a", "one", "{") +
    chunk(undefined, undefined, "}") +
    chunk("b", "two", '{"b":') +
    chunk(undefined, undefined, "1}") +
    done;
  for (const bytes of [false, true]) {
    const { answer, events } = await parse(raw, bytes);
    expect(answer.message.tool_calls).toMatchObject([
      { id: "a", function: { name: "one", arguments: "{}" } },
      { id: "b", function: { name: "two", arguments: '{"b":1}' } },
    ]);
    expect(events.map((e) => e.data)).toMatchObject([{ index: 0 }, { index: 1 }]);
  }
});
it.each(["max_tokens", "MAX_TOKENS", "safety", "SAFETY"])("lý do dừng %s", async (reason) => {
  expect((await parse(delta({ content: "ok" }, reason) + done, true)).answer.finish).toBe(
    reason.toLowerCase() === "safety" ? "filtered" : "length",
  );
});
it.each(["rate_limit_exceeded", "overloaded_error", "context_length_exceeded"])("mã lỗi dạng chữ %s", async (code) => {
  for (const field of ["code", "type"]) {
    const raw = frame({ error: { [field]: code } });
    await expect(parse(raw, true)).rejects.toMatchObject({
      error: { code: code === "context_length_exceeded" ? "context_too_long" : "provider_busy" },
    });
  }
});
it.each(["prompt is too long", "input is too long", "exceeds the maximum number of tokens"])(
  "quá ngữ cảnh %s",
  (msg) => {
    expect(providerError(400, msg).error.code).toBe("context_too_long");
  },
);
it("không tin số token đầu vào bằng 0", async () => {
  const raw = delta({ content: "ok" }) + frame({ usage: { prompt_tokens: 0, completion_tokens: 50 } }) + done;
  expect((await parse(raw, true)).answer.usage).toBeUndefined();
});
it("giới hạn thời gian chờ thử lại", () => {
  expect(providerError(429, "", "120").error.retryAfterMs).toBe(60_000);
});
it("giữ thứ tự chỉ số khi công cụ đến ngược thứ tự", async () => {
  const raw =
    delta({
      tool_calls: [
        { index: 1, id: "b", function: { name: "second" } },
        { index: 0, id: "a", function: { name: "first" } },
      ],
    }) + done;
  expect((await parse(raw, true)).answer.message.tool_calls?.map((c) => c.id)).toEqual(["a", "b"]);
});
it("cắt dữ liệu thô quá 64 MiB dù từng sự kiện nhỏ", async () => {
  const block = new TextEncoder().encode(":" + "a".repeat(1024 * 1024 - 3) + "\n\n");
  let sent = 0;
  const response = new Response(
    new ReadableStream({
      pull(out) {
        if (sent++ < 65) out.enqueue(block);
        else {
          out.enqueue(new TextEncoder().encode(delta({ content: "ok" }) + done));
          out.close();
        }
      },
    }),
  );
  await expect(normalizeChat(response, false, () => {}, { chars: 0 })).rejects.toMatchObject({
    error: { code: "provider_failed" },
  });
  expect(sent).toBeLessThanOrEqual(66);
});
