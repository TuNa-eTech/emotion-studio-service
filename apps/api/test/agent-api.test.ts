import { ProbeCheck, TurnPage, type FinancialReport } from "@app-hub/contracts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { AgentSettings, AgentTurn, AgentEvent, StudioState, type Connection } from "@app-hub/contracts";
import { expect, it, vi, afterEach } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { adminFetch, admin, createTestApp, publicFetch, signIn } from "./helpers.ts";
import { createDb } from "../src/db/client.ts";
import {
  agentTests,
  agentCalls,
  agentTurns,
  providerAccounts,
  aiJobs,
  studioVersions,
} from "../src/db/schema/index.ts";
import type { Frozen } from "../src/services/agent/price.ts";
import { closeCall, sweepAgent } from "../src/services/agent/turns.ts";
import { sweepJobs } from "../src/services/ai-jobs.ts";
import * as provider from "../src/ai/chat-provider.ts";
const db = createDb(env.DB);
const uuid = () => crypto.randomUUID();
const reason = "Kiểm tra Emotion";
const choice = () => ({ model: "emotion-1", feature: "chat", effort: null, requestKey: uuid() });
const message = (content = "Xin chào") => ({ messages: [{ role: "user", content }] });
const script = (step: unknown) => message("simulate:" + JSON.stringify([step]));
const events = (text: string) =>
  text
    .split("\n\n")
    .filter((f) => f.startsWith("event:"))
    .map((f) => AgentEvent.parse({ event: f.split("\n")[0]!.slice(7), data: JSON.parse(f.split("\ndata: ")[1]!) }));
afterEach(() => vi.restoreAllMocks());
async function setup(plan = "pro", balance = 10000) {
  const slug = await createTestApp();
  const email = uuid() + "@example.com";
  const token = await signIn(email);
  const root = "/apps/" + slug;
  const base = "/v1/me" + root;
  const account = await admin<Connection>(
    "POST",
    root + "/ai/connections",
    { provider: "simulated", label: "Test", reason },
    201,
  );
  const settings = AgentSettings.parse({
    enabled: true,
    audience: { mode: "all" },
    dailyMicros: 1000000,
    formula: null,
    models: [
      {
        enabled: true,
        id: "emotion-1",
        name: "Emotion",
        providerAccountId: account.id,
        model: "fixture",
        vision: true,
        contextTokens: 50000,
        maxOutputTokens: 4096,
        efforts: [],
        defaultEffort: null,
        ceilingCredits: 2000,
        isDefault: true,
        evidence: "Test",
        price: { inputMicros: 1000000, cachedMicros: 500000, outputMicros: 2000000 },
      },
    ],
  });
  async function publish(value: unknown, scope = "agent", status = 200) {
    const p = root + "/ai/settings/" + scope;
    const { revision } = await admin<typeof StudioState._output>("GET", p);
    const saved = await admin<typeof StudioState._output>("PUT", p, { revision, reason, settings: { scope, value } });
    return admin<typeof StudioState._output>(
      "POST",
      p + "/publish",
      { revision: saved.revision, version: saved.draft!.id, reason },
      status,
    );
  }
  await publish(settings);
  const license = async (name: string) =>
    admin("POST", root + "/licenses", { email, plan: name, expiresAt: null }, 201);
  if (plan !== "free") await license(plan);
  if (plan === "pro")
    await admin("POST", root + "/credits/grants", { requestKey: uuid(), email, amount: balance, note: reason });
  const request = (path: string, body?: unknown, auth = token, signal?: AbortSignal) =>
    publicFetch(base + path, {
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth },
      method: body ? "POST" : "GET",
      body: JSON.stringify(body),
      signal,
    });
  const api = async (path: string, body?: unknown, status = 200, auth = token) => {
    const r = await request("/agent" + path, body, auth);
    const text = await r.text();
    expect(r.status, text).toBe(status);
    expect(r.headers.get("cache-control")).toBe("no-store");
    return JSON.parse(text);
  };
  const open = async (input = choice()) => AgentTurn.parse(await api("/turns", input));
  const finish = async (id: string) => AgentTurn.parse(await api("/turns/" + id + "/finish", { outcome: "completed" }));
  const call = async (id: string, body: unknown = message(), key: string = uuid()) => {
    const r = await request("/agent/turns/" + id + "/calls/" + key, body);
    const text = await r.text();
    expect(r.status, text).toBe(200);
    return events(text);
  };
  return { api, request, open, finish, call, settings, publish, account, root, license, email };
}

it("giữ một lần, chạy công cụ, tính tổng rồi làm tròn và kiểm kê", async () => {
  const h = await setup();
  expect(await h.api("/models")).toMatchObject({ status: "ready", models: [{ id: "emotion-1" }] });
  const input = choice();
  const [a, b] = await Promise.all([h.open(input), h.open(input)]);
  expect(a).toEqual(b);
  const user = {
    role: "user",
    content:
      'simulate:[{"toolCalls":[{"function":{"name":"read_project"}}],"usage":{"prompt_tokens":101,"completion_tokens":20}},{"text":"Xong","usage":{"prompt_tokens":101,"prompt_cache_hit_tokens":50,"completion_tokens":20}}]',
  };
  const first = await h.call(a.id, {
    messages: [user],
    tools: [{ type: "function", function: { name: "read_project" } }],
  });
  expect(first.map((e) => e.event)).toEqual(["tool", "done"]);
  const done = first.at(-1);
  if (done?.event !== "done") throw Error();
  const second = await h.call(a.id, {
    messages: [
      user,
      done.data.message,
      { role: "tool", tool_call_id: done.data.message.tool_calls![0]!.id, content: "{}" },
    ],
  });
  expect(second.map((e) => e.event)).toEqual(["text", "done"]);
  const result = await h.finish(a.id);
  // (101 + 51 + 50/2 + 40*2) * 0,2 / 0,8 = 64,25
  expect(result).toMatchObject({ status: "settled", chargedCredits: 65, calls: 2, estimated: false });
  expect(await h.finish(a.id)).toEqual(result);
  expect(await h.open(input)).toEqual(result);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({
    held: 0,
    ledger: 9935,
    exceptions: [],
  });
  await h.api("/turns", { ...input, feature: "brand" }, 409);
  await h.api("/turns/" + a.id + "/calls/" + uuid(), message(), 422);
});
it("một khóa chỉ gọi một lần, kể cả cạnh tranh và khi đã xong", async () => {
  const h = await setup();
  const { id } = await h.open();
  const key = uuid();
  const path = "/turns/" + id + "/calls/" + key;
  const spy = vi.spyOn(provider, "chatProvider");
  const run = () => h.request("/agent" + path, script({ text: "OK", delayMs: 60 }));
  const results = await Promise.all([run(), run()]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  await h.api(path, message(), 409);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(await h.api(path)).toMatchObject({ billed: true, status: "done" });
});
it("giữ theo số dư, giới hạn số lượt và từ chối dưới một phần năm", async () => {
  const h = await setup("pro", 2000);
  const start = () => h.request("/agent/turns", choice());
  expect((await Promise.all([start(), start()])).map((r) => r.status).sort()).toEqual([200, 402]);
  const low = await setup("pro", 399);
  expect(await low.api("/turns", choice(), 402)).toMatchObject({
    error: { requiredCredits: 400, shortfallCredits: 1, availableCredits: 399 },
  });
  const full = await setup();
  for (let i = 0; i < 3; i++) await full.open();
  await full.api("/turns", choice(), 429);
});
it("lỗi, thiếu usage, ngắt kết nối và kết thúc giữa lần gọi", async () => {
  const h = await setup();
  const { id } = await h.open();
  for (const [failure, billed] of [
    ["busy", false],
    ["broken", true],
  ] as const) {
    expect((await h.call(id, script({ failure, text: "Một phần" }))).at(-1)).toMatchObject({
      event: "error",
      data: { billed },
    });
  }
  expect((await h.call(id, script({ failure: "no_usage", text: "Xong" }))).at(-1)).toMatchObject({
    event: "done",
    data: { usage: { estimated: true } },
  });
  const key = uuid();
  const path = "/turns/" + id + "/calls/" + key;
  const ctrl = new AbortController();
  const spy = vi.spyOn(provider, "chatProvider");
  const pending = h.request("/agent" + path, script({ text: "Một phần", delayMs: 1500 }), undefined, ctrl.signal);
  await vi.waitFor(() => expect(spy).toHaveBeenCalled());
  await h.api("/turns/" + id + "/calls/" + uuid(), message(), 409);
  expect((await h.finish(id)).status).toBe("closing");
  ctrl.abort();
  await pending;
  expect(await h.api(path)).toMatchObject({
    status: "failed",
    billed: true,
    turn: { status: "settled", estimated: true },
  });
  expect((await h.finish(id)).status).toBe("settled");
});
it("giảm đầu ra trước, không thu quá mức giữ", async () => {
  const h = await setup();
  const { id } = await h.open();
  const spy = vi.spyOn(provider, "chatProvider");
  await h.call(id, script({ text: "OK", usage: { prompt_tokens: 100, completion_tokens: 10000 } }));
  expect(spy.mock.calls[0]![3]).toBeLessThan(4096);
  await h.api("/turns/" + id + "/calls/" + uuid(), message(), 402);
  expect((await h.finish(id)).chargedCredits).toBe(2000);
});
it("Trial cũ không có chat, bổ sung giữa kỳ, trả lại khi bị từ chối", async () => {
  const h = await setup("trial");
  const trial = { enabled: true, credits: 10000, limits: { image: 1, video: 1, audio: 1 } };
  const saved = await h.publish(trial, "trial");
  await db
    .update(studioVersions)
    .set({ settings: { scope: "trial", value: trial } })
    .where(eq(studioVersions.id, saved.published!.id));
  expect(await h.api("/models")).toMatchObject({ status: "trial_disabled", models: [], quota: { limit: 0 } });
  expect(await h.api("/turns", choice(), 403)).toMatchObject({ error: { code: "trial_disabled" } });
  await h.publish({ ...trial, limits: { ...trial.limits, chat: 1 } }, "trial");
  const a = await h.open();
  expect(await h.api("/turns", choice(), 429)).toMatchObject({ error: { kind: "chat", limit: 1, held: 1 } });
  await h.call(a.id, script({ failure: "busy" }));
  expect((await h.finish(a.id)).chargedCredits).toBe(0);
  const b = await h.open();
  await h.call(b.id, script({ text: "OK", usage: { prompt_tokens: 0, completion_tokens: 0 } }));
  const result = await h.finish(b.id);
  expect(result.estimated).toBe(true);
  expect(result.chargedCredits).toBeGreaterThan(0);
  await admin("POST", h.root + "/ai/jobs/" + b.id + "/adjustments", {
    target: "agent",
    amount: result.chargedCredits,
    reason,
    requestKey: uuid(),
  });
  expect(await h.api("/models")).toMatchObject({ quota: { used: 1, held: 0 } });
});
it("quét lượt và lần gọi bỏ dở, cron audio không can thiệp", async () => {
  const h = await setup();
  const a = await h.open();
  const b = await h.open();
  await h.call(b.id);
  const past = new Date(Date.now() - 7200000);
  await db.update(aiJobs).set({ startedAt: past }).where(eq(aiJobs.id, a.id));
  await db
    .update(agentTurns)
    .set({ expiresAt: past })
    .where(inArray(agentTurns.jobId, [a.id, b.id]));
  await db.insert(agentCalls).values({
    jobId: a.id,
    key: uuid(),
    ordinal: 0,
    status: "running",
    startedAt: past,
    inputTokens: 20,
    cachedTokens: 0,
    reservedMicros: 100,
  });
  await sweepJobs(env, db);
  expect((await db.select().from(aiJobs).where(eq(aiJobs.id, a.id)).get())?.status).toBe("running");
  await sweepAgent(db);
  expect(await db.select().from(aiJobs).where(eq(aiJobs.id, a.id)).get()).toMatchObject({
    chargedCredits: 0,
    status: "failed",
  });
  expect(await db.select().from(aiJobs).where(eq(aiJobs.id, b.id)).get()).toMatchObject({
    chargedCredits: 35,
    status: "succeeded",
  });
});
it("kiểm tra lại cấu hình, kết nối và ngân sách trước khi gửi", async () => {
  const h = await setup();
  const { id } = await h.open();
  const m = h.settings.models[0]!;
  const reject = () => h.api("/turns/" + id + "/calls/" + uuid(), message(), 503);
  for (const settings of [{ enabled: false }, { models: [{ ...m, id: "new" }] }, { dailyMicros: 1 }]) {
    await h.publish({ ...h.settings, ...settings });
    await reject();
  }
  await h.publish(h.settings);
  await db.update(providerAccounts).set({ enabled: false }).where(eq(providerAccounts.id, h.account.id));
  await reject();
  expect((await h.finish(id)).calls).toBe(0);
});
it("phân quyền và nhóm thử", async () => {
  const h = await setup("free");
  await h.api("/models", undefined, 401, "");
  expect(await h.api("/models")).toMatchObject({ status: "plan_required", models: [] });
  await h.api("/turns", choice(), 403);
  await h.license("trial");
  expect(await h.api("/models")).toMatchObject({ status: "trial_disabled" });
  const p = await setup();
  const { id } = await p.open();
  await p.api("/turns/" + id + "/finish", { outcome: "completed" }, 404, await signIn(uuid() + "@example.com"));
  await p.publish({ ...p.settings, audience: { mode: "selected", userIds: [] } });
  expect(await p.api("/models")).toMatchObject({ status: "paused" });
  await p.api("/turns", choice(), 503);
});
it("không lưu nội dung vào D1 hoặc ghi nhật ký", async () => {
  const h = await setup();
  const { id } = await h.open();
  const logs = (["log", "warn", "info", "debug", "error"] as const).map((k) => vi.spyOn(console, k));
  const marker = "PRIVATE_TEST_MARKER";
  const text = "simulate:" + JSON.stringify([{ text: marker }]);
  const event = await h.call(id, {
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text },
          { type: "image_url", image_url: { url: "data:image/png;base64," + btoa(marker) } },
        ],
      },
    ],
    tools: [{ type: "function", function: { name: "tool", description: marker } }],
  });
  expect(event.at(-1)?.event).toBe("done");
  await h.finish(id);
  const tables = await env.DB.prepare(
    "select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '_cf_%'",
  ).all<{ name: string }>();
  for (const { name } of tables.results)
    expect(JSON.stringify(await env.DB.prepare('select * from "' + name + '"').all())).not.toContain(marker);
  expect(JSON.stringify(logs.map((s) => s.mock.calls))).not.toContain(marker);
});
it("từ chối công bố cấu hình sai", async () => {
  const h = await setup();
  const s = h.settings;
  const m = s.models[0]!;
  for (const change of [
    { models: [] },
    { models: [m, m] },
    { audience: { mode: "selected", userIds: ["missing"] } },
    ...[
      { isDefault: false },
      { providerAccountId: uuid() },
      { maxOutputTokens: m.contextTokens },
      { price: { ...m.price, inputMicros: 0 } },
      { price: { ...m.price, outputMicros: 0 } },
      { defaultEffort: "low" },
    ].map((p) => ({ models: [{ ...m, ...p }] })),
  ]) {
    await h.publish({ ...s, ...change }, "agent", 422);
  }
  expect(AgentSettings.safeParse({ ...s, models: [{ ...m, price: { ...m.price, inputVnd: 1 } }] }).success).toBe(false);
});
it("media không thấy lượt, không thể dùng lại khóa giữa hai dịch vụ", async () => {
  const h = await setup();
  const input = choice();
  const { id } = await h.open(input);
  const media = {
    requestKey: input.requestKey,
    request: { capability: "speech.generate.v1", input: { voice: "test", text: "Xin chào" } },
  };
  expect((await h.request("/ai/jobs", media)).status).toBe(409);
  for (const suffix of ["/" + id, "/" + id + "/result", "?requestKey=" + input.requestKey])
    expect((await h.request("/ai/jobs" + suffix)).status).toBe(404);
  expect(await admin("GET", h.root + "/ai/jobs")).toEqual([]);
  const day = new Date().toISOString().slice(0, 10);
  expect(await admin("POST", h.root + "/reports/query", { from: day, to: day })).toMatchObject({
    jobs: [],
    totals: { count: 0 },
  });
  await admin("POST", h.root + "/ai/jobs/" + id + "/resolve", { outcome: "refund" }, 404);
  expect((await h.open(input)).status).toBe("open");
  await h.call(id);
  await h.finish(id);
  await admin("POST", h.root + "/ai/jobs/" + id + "/adjustments", { requestKey: uuid(), amount: 1, reason }, 404);
  expect((await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get())?.adjustedCredits).toBe(0);
  const other = choice();
  const job = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
  await db.insert(aiJobs).values({
    accountId: job!.accountId,
    id: uuid(),
    requestKey: other.requestKey,
    request: { capability: "speech.generate.v1", input: { voice: "test", text: "Xin chào" } },
    heldCredits: 0,
    creditsPer1000: 1,
    provider: "simulated",
  });
  await h.api("/turns", other, 409);
});
it("hai yêu cầu kết thúc đồng thời và giá đã chốt", async () => {
  const h = await setup();
  const { id } = await h.open();
  await h.publish({
    ...h.settings,
    formula: { method: "markup", basisPoints: 5000 },
    models: h.settings.models.map((m) => ({ ...m, price: { ...m.price, outputMicros: 100 } })),
  });
  await h.call(id);
  const [a, b] = await Promise.all([h.finish(id), h.finish(id)]);
  expect(a).toEqual(b);
  expect(a.chargedCredits).toBe(35);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ exceptions: [], held: 0 });
});
it("hai lượt tranh ngân sách ngày và giới hạn 60 lần gọi", async () => {
  const h = await setup();
  await h.publish({ ...h.settings, dailyMicros: 9000 });
  const a = await h.open();
  const b = await h.open();
  const run = (id: string) =>
    h.request("/agent/turns/" + id + "/calls/" + uuid(), script({ text: "OK", delayMs: 300 }));
  expect((await Promise.all([run(a.id), run(b.id)])).map((r) => r.status).sort()).toEqual([200, 503]);
  const c = await h.open();
  const insert = (ordinal: number) =>
    db.insert(agentCalls).values({
      jobId: c.id,
      key: uuid(),
      ordinal,
      status: "failed",
      inputTokens: 0,
      cachedTokens: 0,
      reservedMicros: 0,
    });
  await db.batch([insert(0), ...Array.from({ length: 59 }, (_, i) => insert(i + 1))]);
  await h.api("/turns/" + c.id + "/calls/" + uuid(), message(), 429);
});

it("duyệt đúng cách gọi và từ chối khi thiếu khóa", async () => {
  const h = await setup();
  const m = h.settings.models[0]!;
  await db.update(providerAccounts).set({ provider: "vilao" }).where(eq(providerAccounts.id, h.account.id));
  expect(await h.publish(h.settings, "agent", 422)).toMatchObject({
    error: { message: expect.stringContaining("Chưa duyệt") },
  });
  const approve = (calling: typeof m.calling) =>
    admin("POST", h.root + "/ai/approvals", {
      providerAccountId: m.providerAccountId,
      model: m.model,
      capability: "agent.chat.v1",
      calling,
      reason,
      approved: true,
    });
  await approve({ ...m.calling, returnReasoning: true });
  expect(await h.publish(h.settings, "agent", 422)).toMatchObject({
    error: { message: expect.stringContaining("Chưa duyệt") },
  });
  await approve(m.calling);
  expect(await h.publish(h.settings, "agent", 422)).toMatchObject({
    error: { message: expect.stringContaining("Không đọc được") },
  });
});
it("hạn mức chat 0 tắt Trial", async () => {
  const h = await setup("trial");
  await h.publish({ enabled: true, credits: 10000, limits: { image: 0, video: 0, audio: 0, chat: 0 } }, "trial");
  expect(await h.api("/models")).toMatchObject({ status: "trial_disabled", models: [] });
  expect(await h.api("/turns", choice(), 403)).toMatchObject({ error: { code: "trial_disabled" } });
});
it("thử lại khi D1 lỗi một lần và không ghi đè lần gọi đã đóng", async () => {
  const h = await setup();
  const { id } = await h.open();
  const key = uuid();
  const job = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
  await db
    .insert(agentCalls)
    .values({ jobId: id, key, ordinal: 0, status: "running", inputTokens: 20, cachedTokens: 0, reservedMicros: 100 });
  const spy = vi.spyOn(db, "batch").mockRejectedValueOnce(new Error("D1"));
  const record = (outputTokens: number) =>
    closeCall(
      db,
      id,
      key,
      job!.snapshot as Frozen,
      { inputTokens: 100, outputTokens, cachedTokens: 0, estimated: false },
      true,
    );
  expect((await record(20)).usedCredits).toBe(35);
  expect(spy).toHaveBeenCalledTimes(2);
  expect((await record(40)).usedCredits).toBe(35);
});
it("quét hơn mười lần gọi và lượt tồn đọng", async () => {
  const h = await setup("pro", 50000);
  await h.publish({ ...h.settings, maxOpenTurns: 24 });
  const ids: string[] = [];
  for (let i = 0; i < 24; i++) {
    const { id } = await h.open();
    ids.push(id);
    if (i < 12)
      await db.insert(agentCalls).values({
        jobId: id,
        key: uuid(),
        ordinal: 0,
        status: "running",
        startedAt: new Date(0),
        inputTokens: 10,
        cachedTokens: 0,
        reservedMicros: 100,
      });
  }
  await db
    .update(agentTurns)
    .set({ expiresAt: new Date(0) })
    .where(inArray(agentTurns.jobId, ids));
  await sweepAgent(db);
  expect((await db.select().from(agentCalls).where(eq(agentCalls.status, "running"))).length).toBe(0);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ held: 0, exceptions: [] });
}, 15000);
it("dừng quét sau 20 giây", async () => {
  const h = await setup();
  const { id } = await h.open();
  await db
    .update(agentTurns)
    .set({ expiresAt: new Date(0) })
    .where(eq(agentTurns.jobId, id));
  const now = Date.now();
  const clock = vi
    .spyOn(Date, "now")
    .mockReturnValueOnce(now)
    .mockReturnValue(now + 21000);
  try {
    await sweepAgent(db);
  } finally {
    clock.mockRestore();
  }
  expect((await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get())?.status).toBe("running");
  await h.finish(id);
});
it("chỉ ghi tối đa ba lần khi D1 liên tục lỗi", async () => {
  const h = await setup();
  const { id } = await h.open();
  const job = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
  const spy = vi.spyOn(db, "batch").mockRejectedValue(new Error("D1"));
  await expect(
    closeCall(
      db,
      id,
      uuid(),
      job!.snapshot as Frozen,
      { inputTokens: 10, outputTokens: 10, cachedTokens: 0, estimated: false },
      true,
    ),
  ).rejects.toThrow("D1");
  expect(spy).toHaveBeenCalledTimes(3);
});
it("ưu tiên đúng 100 lần gọi và 100 lượt cũ nhất", async () => {
  const h = await setup();
  const { id } = await h.open();
  const template = await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
  // Dùng các job không giữ tiền để tạo lô lớn mà không thay đổi ví của lượt mẫu.
  const ids = Array.from({ length: 102 }, uuid);
  for (const [i, jobId] of ids.entries()) {
    const age = new Date(1000 - i);
    await db.batch([
      db.insert(aiJobs).values({ ...template!, id: jobId, requestKey: uuid(), heldCredits: 0 }),
      db.insert(agentTurns).values({ jobId, feature: "chat", ceilingCredits: 2000, expiresAt: age }),
    ]);
    if (i)
      await db.insert(agentCalls).values({
        jobId,
        key: uuid(),
        ordinal: 0,
        status: "running",
        startedAt: age,
        inputTokens: 10,
        cachedTokens: 0,
        reservedMicros: 100,
      });
  }
  await sweepAgent(db);
  expect((await db.select().from(agentCalls).where(eq(agentCalls.status, "running"))).map((c) => c.jobId)).toEqual([
    ids[1],
  ]);
  expect(
    (
      await db
        .select()
        .from(aiJobs)
        .where(and(eq(aiJobs.accountId, template!.accountId), eq(aiJobs.status, "running")))
    )
      .map((j) => j.id)
      .sort(),
  ).toEqual([id, ids[0], ids[1]].sort());
}, 20000);
it("rời đi trước khi gửi thì không thu và không phát sinh giá vốn", async () => {
  const h = await setup();
  const { id } = await h.open();
  const cancel = new AbortController();
  cancel.abort();
  const spy = vi.spyOn(provider, "chatProvider");
  const key = uuid();
  const path = "/turns/" + id + "/calls/" + key;
  await h.request("/agent" + path, message(), undefined, cancel.signal);
  expect(spy).not.toHaveBeenCalled();
  expect(await h.api(path)).toMatchObject({ billed: false, status: "failed" });
  expect((await db.select().from(agentCalls).where(eq(agentCalls.key, key)).get())?.costMicros).toBe(0);
});

const day = new Date().toISOString().slice(0, 10);
const report = (root: string) => admin<FinancialReport>("POST", root + "/reports/query", { from: day, to: day });
it("chạy thử từ bản nháp một lần, ghi chi phí và chỉ lưu kết luận", async () => {
  const h = await setup();
  const path = "/api" + h.root + "/studio/agent/tests";
  const spy = vi.spyOn(provider, "chatProvider");
  const run = async (model: string, status = 200, id = uuid(), denied = false) => {
    const m = h.settings.models[0]!;
    const init = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestKey: id,
        dailyMicros: 1000000,
        model: {
          ...m,
          model,
          efforts: ["high", "low"],
          defaultEffort: "high",
          calling: { ...m.calling, reasoningEffort: true },
        },
      }),
    };
    const res = denied
      ? await createAdminApp(async () => ({ email: "test@example.org" })).fetch(
          new Request(new URL(path, env.API_ORIGIN), init),
          { ...env, AI_ADMIN_GRANTS: "{}" },
          createExecutionContext(),
        )
      : await adminFetch(path, init);
    const raw = await res.text();
    expect(res.status, raw).toBe(status);
    return status !== 200
      ? []
      : raw
          .trim()
          .split("\n\n")
          .map((l) => ProbeCheck.parse(JSON.parse(l.slice(6))));
  };
  const id = uuid();
  await run("fixture", 403, id, true);
  const checks = await run("fixture", 200, id);
  expect(checks.map((x) => x.status)).toEqual(Array(7).fill("passed"));
  await run("fixture", 409, id);
  expect(spy).toHaveBeenCalledTimes(8);
  expect(spy.mock.calls.map(([m]) => m.effort)).toEqual(["low", "low", "low", "low", "low", "low", "high", "low"]);
  expect(spy.mock.calls.every((args) => args[3] === 2048)).toBe(true);
  const cost = checks.reduce((s, c) => s + c.costMicros, 0);
  await admin("POST", h.root + "/reports/rules", {
    scope: "app",
    target: "",
    cycle: "day",
    limitMicros: 1,
    enabled: true,
  });
  expect((await report(h.root)).alerts).toMatchObject([{ confirmed: cost, active: true }]);
  const stored = await db.select().from(agentTests).where(eq(agentTests.id, id)).get();
  expect(stored).toMatchObject({ costMicros: cost, checks, reservedMicros: 0, actor: "editor@example.com" });
  const audit = JSON.stringify(await admin("GET", h.root + "/ai/audit"));
  expect(audit).toContain("agent.result");
  expect(audit).toContain("Dùng kết quả công cụ");
  expect(audit).not.toMatch(/read_scene|read_project|Bình minh|Dữ liệu mẫu|data:image|Đã nhận/);
  expect(JSON.stringify(stored)).not.toMatch(/read_scene|read_project|Bình minh|Dữ liệu mẫu|data:image|Đã nhận/);
  expect((await report(h.root)).agent).toMatchObject({ tests: 1, testCostMicros: cost, messages: 0 });
  for (const [model, index, status] of [
    ["refuse-limit", 0, "failed"],
    ["ignore-tools", 1, "failed"],
    ["wrong-result", 1, "failed"],
    ["serial", 2, "warning"],
    ["blind", 3, "failed"],
    ["no-usage", 4, "warning"],
    ["no-stream", 0, "warning"],
    ["no-effort", 5, "failed"],
  ] as const) {
    const steps = await run(model);
    expect(steps[index]?.status, model).toBe(status);
    if (index < 2 && status === "failed") expect(steps.at(-1)?.status).toBe("skipped");
  }
  await h.publish({ ...h.settings, dailyMicros: cost });
  await run("fixture", 503);
});
it("lọc tin nhắn, phân trang và hoàn đúng số đã thu", async () => {
  const h = await setup();
  const { id } = await h.open();
  const path = h.root + "/studio/agent/turns";
  const list = async (q = "") => TurnPage.parse(await admin("GET", path + q));
  const adjust = (amount: number, status = 200, requestKey = uuid()) =>
    admin("POST", h.root + "/ai/jobs/" + id + "/adjustments", { target: "agent", amount, requestKey, reason }, status);
  await adjust(1, 422);
  expect((await list("?state=open")).items[0]?.id).toBe(id);
  await h.call(id, script({ text: "ok", failure: "no_usage" }));
  const charge = (await h.finish(id)).chargedCredits!;
  const row = (await list("?state=settled&person=example.com&feature=chat&model=emotion-1&estimated=yes")).items[0];
  expect(row).toMatchObject({ chargedCredits: charge, calls: [{ ordinal: 1, estimated: true, status: "done" }] });
  for (const f of ["state=open", "person=other", "feature=brand", "model=other", "estimated=no"])
    expect((await list("?" + f)).items).toEqual([]);
  await adjust(charge + 1, 422);
  const key = uuid();
  await adjust(charge, 200, key);
  await adjust(charge, 200, key);
  expect((await list()).items[0]?.adjustedCredits).toBe(charge);
  expect((await report(h.root)).agent.issues).toBe(0);
  for (let i = 0; i < 25; i++) await h.finish((await h.open()).id);
  expect((await list()).more).toBe(true);
  expect((await list("?page=2")).items.map((t) => t.id)).toEqual([id]);
});
it("giữ riêng số liệu media, cộng cả chi phí không thu và phát hiện sổ lệch", async () => {
  const h = await setup();
  const { id } = await h.open();
  const j = (await db.select().from(aiJobs).where(eq(aiJobs.id, id)).get())!;
  const snapshot = { ...j.snapshot!, agent: undefined };
  await db.insert(aiJobs).values({
    ...j,
    id: uuid(),
    requestKey: uuid(),
    snapshot,
    request: { capability: "speech.generate.v1", input: { text: "test", voice: "test" } },
    heldCredits: 0,
    chargedCredits: 0,
    status: "failed",
  });
  const before = await report(h.root);
  expect(before.mediaTotals.count).toBe(1);
  await h.call(id, script({ failure: "broken" }));
  await h.call(id);
  const t = await h.finish(id);
  await admin("POST", h.root + "/reports/rules", {
    scope: "model",
    target: "fixture",
    cycle: "day",
    limitMicros: 1,
    enabled: true,
  });
  const after = await report(h.root);
  expect(after.alerts.find((a) => a.reason === "limit")).toMatchObject({
    confirmed: after.totals.confirmed,
    estimated: after.totals.estimated,
  });
  expect(after.mediaTotals).toEqual(before.mediaTotals);
  expect(after.agent).toMatchObject({
    messages: 1,
    people: 1,
    calls: 2,
    medianCalls: 2,
    credits: t.chargedCredits,
    failedShare: 0.5,
    issues: 0,
  });
  expect(after.totals.confirmed + after.totals.estimated).toBe(after.agent.costMicros);
  expect(after.totals.estimated).toBeGreaterThan(0);
  await db.update(agentTurns).set({ costMicros: 0 }).where(eq(agentTurns.jobId, id));
  expect((await report(h.root)).agent.issues).toBe(1);
});
it("tính giá mẫu theo biên danh mục và giới hạn tin Trial", async () => {
  const h = await setup();
  await h.publish({ enabled: true, credits: 100000, limits: { chat: 2, image: 0, video: 0, audio: 0 } }, "trial");
  const path = h.root + "/studio/agent/estimate";
  const price = h.settings.models[0]!.price;
  expect(await admin("POST", path, { price, formula: null })).toEqual({
    reservedMicros: 52960,
    costMicros: 109500,
    credits: 27375,
    trialMessages: 2,
  });
  expect(await admin("POST", path, { price, formula: { method: "markup", basisPoints: 0 } })).toEqual({
    reservedMicros: 52960,
    costMicros: 109500,
    credits: 21900,
    trialMessages: 2,
  });
});

it("giữ mã HTTP cho quản trị, chỉ ghi giá vốn khi có thể phát sinh phí", async () => {
  const h = await setup();
  const { id } = await h.open();
  for (const httpStatus of [401, 402, 403, 404, 422, 429, 500, 503]) {
    const result = await h.call(id, script({ httpStatus }));
    expect(JSON.stringify(result)).not.toContain("httpStatus");
  }
  await h.finish(id);
  const row = TurnPage.parse(await admin("GET", h.root + "/studio/agent/turns")).items[0]!;
  expect(row.calls.map((c) => c.httpStatus)).toEqual([401, 402, 403, 404, 422, 429, 500, 503]);
  expect(row.calls.slice(0, 6).every((c) => !c.billed && c.costMicros === 0)).toBe(true);
  expect(row.calls.slice(6).every((c) => !c.billed && c.costMicros > 0 && c.estimated)).toBe(true);
  expect(row.chargedCredits).toBe(0);
});
it("chạy thử giải thích từng lỗi, không tính vốn cho yêu cầu bị từ chối", async () => {
  const h = await setup();
  const model = h.settings.models[0]!;
  for (const [name, pattern, free] of [
    ["wrong-key", /khóa/i, true],
    ["no-balance", /số dư/i, true],
    ["missing-model", /tên model/i, true],
    ["refuse-limit", /max_completion_tokens/, true],
    ["refuse-effort", /Gửi mức suy nghĩ/, true],
    ["short-answer", /hết.*token/i, false],
    ["seller-error", /nhà cung cấp.*thử lại/i, false],
  ] as const) {
    const r = await adminFetch("/api" + h.root + "/studio/agent/tests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestKey: uuid(),
        dailyMicros: 1000000,
        model: {
          ...model,
          model: name,
          efforts: ["high", "low"],
          defaultEffort: "high",
          calling: { ...model.calling, reasoningEffort: true },
        },
      }),
    });
    const raw = await r.text();
    expect(raw).not.toContain("private-marker");
    const first = ProbeCheck.parse(JSON.parse(raw.split("\n\n")[0]!.slice(6)));
    expect(first.note, name).toMatch(pattern);
    expect(first.costMicros === 0, name).toBe(free);
  }
});

it("hướng dẫn riêng cho lỗi mạng, quá giờ, sai định dạng, chuyển hướng và quá tải", async () => {
  const h = await setup();
  const chat = vi.spyOn(provider, "chatProvider");
  const { ChatError } = await import("../src/ai/chat-stream.ts");
  const network = new ChatError();
  network.causeKind = "connection";
  for (const [error, match] of [
    [network, /mạng/],
    [new ChatError("provider_timeout"), /thời gian/],
    [new Response("<html>private-marker"), /định dạng/],
    [Object.assign(new ChatError(), { httpStatus: 307 }), /chuyển hướng/],
    [Object.assign(new ChatError("provider_busy"), { httpStatus: 429 }), /bận/],
  ] as const) {
    if (error instanceof Response) chat.mockResolvedValueOnce(error);
    else chat.mockRejectedValueOnce(error);
    const r = await adminFetch("/api" + h.root + "/studio/agent/tests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestKey: uuid(), dailyMicros: 1000000, model: h.settings.models[0] }),
    });
    const raw = await r.text();
    expect(raw).not.toContain("private-marker");
    const first = ProbeCheck.parse(JSON.parse(raw.split("\n\n")[0]!.slice(6)));
    expect(first.note).toMatch(match);
    if (error === network || (error instanceof ChatError && error.error.code === "provider_timeout"))
      expect(first.costMicros).toBeGreaterThan(0);
  }
});
it("hết lượt chat Trial chỉ được dùng phần cấp tay và đối soát đúng", async () => {
  const h = await setup("trial");
  await h.publish({ enabled: true, credits: 10000, limits: { image: 1, video: 1, audio: 1, chat: 1 } }, "trial");
  const first = await h.open();
  await h.call(first.id);
  await h.finish(first.id);
  expect(await h.api("/models")).toMatchObject({ quota: { used: 1, held: 0 } });
  await admin("POST", h.root + "/credits/grants", { requestKey: uuid(), email: h.email, amount: 1500, note: reason });
  expect(await h.api("/models")).toMatchObject({ status: "ready", quota: null });
  const turn = await h.open();
  expect(turn.heldCredits).toBe(1500);
  await h.call(turn.id);
  expect((await h.finish(turn.id)).chargedCredits).toBeGreaterThan(0);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ held: 0, exceptions: [] });
});

it.each(["free", "trial"])("Emotion dùng credit cấp tay trên %s kể cả khi giữ toàn bộ số dư", async (plan) => {
  const h = await setup(plan);
  await admin("POST", h.root + "/credits/grants", { requestKey: uuid(), email: h.email, amount: 2000, note: reason });
  expect(await h.api("/models")).toMatchObject({ status: "ready", quota: null });
  const t = await h.open();
  expect(t.heldCredits).toBe(2000);
  expect((await h.call(t.id)).at(-1)?.event).toBe("done");
  expect((await h.finish(t.id)).chargedCredits).toBeGreaterThan(0);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ held: 0, exceptions: [] });
});


it.each(["free", "trial"])("ngưỡng hiển thị ở CMS khớp số dư thực %s khi Trial không có lượt chat", async (plan) => {
  const h = await setup(plan);
  const price = h.settings.models[0]!;
  await h.publish({ ...h.settings, models: [{ ...price, ceilingCredits: 50_000 }] });
  if (plan === "trial")
    await h.publish({ enabled: true, credits: 300_000, limits: { chat: 0, image: 1, video: 0, audio: 0 } }, "trial");
  const grant = (amount: number) =>
    admin("POST", h.root + "/credits/grants", { requestKey: uuid(), email: h.email, amount, note: reason });
  await grant(9999);
  expect(await h.api("/turns", choice(), 402)).toMatchObject({ error: { code: "insufficient_credit" } });
  await grant(1);
  const turn = await h.open();
  expect(turn.heldCredits).toBe(10_000);
  await h.call(turn.id);
  expect((await h.finish(turn.id)).chargedCredits).toBeGreaterThan(0);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ held: 0, exceptions: [] });
});

it("tắt riêng Emotion giữa lượt, trả giữ rồi công bố lại bản tốt, không đổi danh mục", async () => {
  const h = await setup();
  const catalog = h.root + "/ai/settings/catalog";
  const before = await admin("GET", catalog);
  const turn = await h.open();
  await h.call(turn.id);
  await h.publish({ ...h.settings, enabled: false });
  expect(await h.api("/models")).toMatchObject({ status: "paused", models: [] });
  await h.api("/turns", choice(), 503);
  const blocked = await h.request("/agent/turns/" + turn.id + "/calls/" + uuid(), message());
  expect(blocked.status).toBe(503);
  const receipt = await h.finish(turn.id);
  expect(receipt.calls).toBe(1);
  expect(receipt.chargedCredits).toBeGreaterThan(0);
  expect(await admin("POST", h.root + "/ai/wallets/audit", {})).toMatchObject({ held: 0, exceptions: [] });
  await h.publish(h.settings);
  expect(await h.api("/models")).toMatchObject({ status: "ready" });
  expect(await admin("GET", catalog)).toEqual(before);
});
