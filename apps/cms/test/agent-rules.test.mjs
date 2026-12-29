import test from "node:test";
import assert from "node:assert/strict";
import { AgentCalling, callingKey } from "@app-hub/contracts";
import {
  connectionProblem,
  minimumCredits,
  modelErrors,
  probeResult,
  publishProblems,
  sameTarget,
  targetProblem,
} from "../src/components/ai/agent-rules.ts";
import { connectionUsage } from "../src/components/ai/connection-usage.ts";

const account = { id: crypto.randomUUID(), provider: "vilao", enabled: true, environment: "production" };
const m = {
  id: "example",
  name: "Trợ lý",
  enabled: true,
  providerAccountId: account.id,
  model: "new/provider:model",
  contextTokens: 4000,
  maxOutputTokens: 1024,
  ceilingCredits: 50000,
  isDefault: true,
  efforts: [],
  defaultEffort: null,
  evidence: "",
  calling: AgentCalling.parse({}),
  vision: false,
  price: { inputMicros: 1000000, cachedMicros: 500000, outputMicros: 2000000 },
};
const approval = {
  providerAccountId: account.id,
  model: m.model,
  capability: "agent.chat.v1",
  mapping: callingKey(m.calling),
};
const checks = [
  "Trả lời từng phần",
  "Dùng kết quả công cụ",
  "Hai công cụ",
  "Nhận biết ảnh",
  "Số token và bộ nhớ đệm",
  "Mức suy nghĩ",
].map((name, i) => ({ name, calls: i === 1 ? 2 : 1, status: i === 3 || i === 5 ? "skipped" : "passed" }));
const step = (i, status) => checks.map((s, index) => (i === index ? { ...s, status } : s));

test("chỉ nhận kết nối đúng loại, đang bật và có URL hợp lệ khi tùy chỉnh", () => {
  for (const change of [
    { enabled: false },
    { provider: "runway" },
    { provider: "custom", baseUrl: "http://localhost" },
    { provider: "simulated" },
  ])
    assert(connectionProblem({ ...account, ...change }));
  assert(connectionProblem());
  for (const change of [
    {},
    { provider: "custom", baseUrl: "https://api.example.org/v1" },
    { provider: "simulated", environment: "development" },
  ])
    assert.equal(connectionProblem({ ...account, ...change }), "");
});

test("phê duyệt gắn với đúng tên thật, kiểu gọi và kết nối", () => {
  for (const change of [
    { model: "unknown" },
    { providerAccountId: crypto.randomUUID() },
    { calling: { ...m.calling, includeUsage: false } },
  ]) {
    assert(!sameTarget(m, { ...m, ...change }));
    assert(targetProblem({ ...m, ...change }, [account], [approval]));
  }
  assert(targetProblem(m, [account], [{ ...approval, capability: "image.generate.v1" }]));
  assert.equal(targetProblem({ ...m, name: "Đổi nhãn" }, [account], [approval]), "");
});

test("kiểm tra trước khi lưu và khi công bố, vẫn cho phép tắt khẩn cấp", () => {
  assert.deepEqual(modelErrors(m, [m]), []);
  assert.match(modelErrors(m, [m, m]).join(), /trùng/);
  for (const change of [
    { name: " " },
    { id: "A!" },
    { model: "" },
    { maxOutputTokens: 1023 },
    { contextTokens: 1024 },
    { efforts: ["low"], defaultEffort: "high" },
    { ceilingCredits: 0 },
  ])
    assert(modelErrors({ ...m, ...change }, [m]).length);
  const settings = { enabled: true, dailyMicros: 1000000, models: [m] };
  assert.deepEqual(publishProblems(settings, [account], [approval]), []);
  for (const change of [
    { dailyMicros: 0 },
    { models: [] },
    { models: [{ ...m, price: { ...m.price, inputMicros: 0 } }] },
    { models: [m, m] },
  ])
    assert(publishProblems({ ...settings, ...change }, [account], [approval]).length);
  assert.deepEqual(publishProblems({ ...settings, enabled: false }, [], []), []);
  assert.equal(minimumCredits(50000), 10000);
  assert.equal(minimumCredits(50001), 10001);
});

test("không cho duyệt mới khi luồng thử thiếu, lặp, bỏ qua bước bắt buộc hay có lỗi", () => {
  assert.equal(probeResult(m, checks), "passed");
  for (const incomplete of [
    [],
    checks.slice(0, -1),
    [...checks, checks[0]],
    step(1, "skipped"),
    checks.map((s) => ({ ...s, calls: 1 })),
    [checks[0], checks[0], ...checks.slice(2)],
  ])
    assert.equal(probeResult(m, incomplete), "incomplete");
  assert.equal(probeResult({ ...m, vision: true }, checks), "incomplete");
  assert.equal(probeResult({ ...m, vision: true }, step(3, "passed")), "passed");
  assert.equal(probeResult(m, step(3, "failed")), "failed");
  assert.equal(probeResult(m, step(2, "warning")), "warning");
  assert.equal(probeResult(m, step(4, "warning")), "warning");
  const withEfforts = { ...m, efforts: ["high", "low"], calling: { ...m.calling, reasoningEffort: true } };
  const results = [
    ...checks.slice(0, -1),
    ...["Cao", "Thấp"].map((level) => ({ ...checks[0], name: "Suy nghĩ · " + level })),
  ];
  assert.equal(probeResult(withEfforts, checks), "incomplete");
  assert.equal(probeResult(withEfforts, results), "passed");
});

test("Dùng cho giữ model đã công bố dù nháp chuyển khóa, không nhân đôi model không đổi", () => {
  const version = (revision, models) => ({ revision, settings: { scope: "agent", value: { enabled: true, models } } });
  const moved = { ...m, providerAccountId: "second" };
  const same = { ...m, id: "same" };
  const state = { published: version(2, [m, same]), draft: version(3, [same, moved]) };
  assert.deepEqual(
    connectionUsage(state, account.id).map((x) => [x.model.id, x.published, x.target]),
    [
      [m.id, true, undefined],
      [same.id, true, 0],
    ],
  );
  assert.deepEqual(
    connectionUsage(state, "second").map((x) => [x.model.id, x.published, x.target]),
    [[m.id, false, 1]],
  );
  assert.equal(connectionUsage({ ...state, draft: null }, account.id).length, 2);
  assert.equal(connectionUsage(state, "other").length, 0);
});
