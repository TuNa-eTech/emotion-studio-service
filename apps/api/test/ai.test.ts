import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { AdminAiJob, AiJob, CreditBalance, CreditEntry } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { type AiOutput, ProviderRejected } from "../src/ai/provider.ts";
import { createDb } from "../src/db/client.ts";
import { aiJobs } from "../src/db/schema/index.ts";
import worker from "../src/index.ts";
import { createJob, processJob, sweepJobs } from "../src/services/ai-jobs.ts";
import { requireApp } from "../src/services/apps.ts";
import { requireUserByEmail } from "../src/services/licenses.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";

// Giá tạm: 1 credit cho mỗi ký tự, nên "0123456789" tốn đúng 10 credit.
const TEXT = "0123456789";
const db = createDb(env.DB);

let app: string;
let email: string;
let headers: Record<string, string>;
// Chặn Queue thật để mỗi test tự quyết định job chạy lúc nào và mấy lần.
let send: MockInstance<typeof env.AI_JOBS.send>;

beforeEach(async () => {
  send = vi.spyOn(env.AI_JOBS, "send").mockResolvedValue(undefined as never);
  app = await createTestApp();
  email = `${crypto.randomUUID()}@example.com`;
  headers = { Authorization: `Bearer ${await signIn(email)}` };
});
afterEach(() => vi.restoreAllMocks());

const me = (path: string, init?: RequestInit) => publicFetch(`/v1/me/apps/${app}${path}`, { headers, ...init });
const balance = async () => ((await (await me("/credits")).json()) as CreditBalance).balance;
const entries = async () => (await (await me("/credits/entries")).json()) as CreditEntry[];
const getJob = async (id: string) => (await (await me(`/ai/jobs/${id}`)).json()) as AiJob;

const grant = (amount: number, requestKey: string = crypto.randomUUID(), status = 200) =>
  admin<CreditBalance>("POST", `/apps/${app}/credits/grants`, { requestKey, email, amount, note: "Thử" }, status);

const speech = (text = TEXT) => ({ capability: "speech.generate.v1" as const, input: { text, voice: "an" } });
const submit = (requestKey: string = crypto.randomUUID(), text?: string) =>
  me("/ai/jobs", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ requestKey, request: speech(text) }),
  });
async function submitted(): Promise<AiJob> {
  const response = await submit();
  expect(response.status).toBe(202);
  return response.json();
}

const output = (units: number): AiOutput => ({
  body: new TextEncoder().encode("am thanh"),
  contentType: "audio/mpeg",
  units,
  requestId: "req-1",
});
const providers = (generate: () => Promise<AiOutput>) => ({ simulated: { generate: vi.fn(generate) } });

/** Sổ và số dư phải luôn khớp, dù job kết thúc kiểu gì. */
async function expectBalance(expected: number) {
  expect(await balance()).toBe(expected);
  expect((await entries()).reduce((sum, entry) => sum + entry.amount, 0)).toBe(expected);
}

describe("cộng credit", () => {
  it("gửi lại cùng mã thì chỉ cộng một lần", async () => {
    const key = crypto.randomUUID();
    expect(await grant(100, key)).toEqual({ balance: 100 });
    expect(await grant(100, key)).toEqual({ balance: 100 });
    await grant(999, key, 409);
    await expectBalance(100);
  });

  it("credit của app này không dùng được ở app khác", async () => {
    await grant(100);
    app = await createTestApp();
    await expectBalance(0);
    expect((await submit()).status).toBe(402);
  });
});

describe("tạo job", () => {
  it("giữ credit, gửi vào Queue, chạy xong thì tải được kết quả", async () => {
    await grant(100);
    const job = await submitted();
    expect(job).toMatchObject({ status: "queued", heldCredits: 10, chargedCredits: null, resultUrl: null });
    expect(send).toHaveBeenCalledExactlyOnceWith({ jobId: job.id });
    await expectBalance(90);

    const batch = createMessageBatch("app-hub-ai-jobs", [
      { id: "1", timestamp: new Date(), attempts: 1, body: { jobId: job.id } },
    ]);
    const ctx = createExecutionContext();
    await worker.queue(batch, env);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["1"]);

    const done = await getJob(job.id);
    expect(done).toMatchObject({ status: "succeeded", chargedCredits: 10 });
    await expectBalance(90);
    const result = await publicFetch(done.resultUrl ?? "", { headers });
    expect(result.headers.get("Content-Type")).toBe("audio/wav");
    expect(new TextDecoder().decode((await result.arrayBuffer()).slice(0, 4))).toBe("RIFF");
  });

  it("gửi lại cùng mã trả về job cũ và không giữ thêm credit", async () => {
    await grant(100);
    const key = crypto.randomUUID();
    const responses = await Promise.all([submit(key), submit(key), submit(key)]);
    const jobs = await Promise.all(responses.map((response) => response.json() as Promise<AiJob>));
    expect(new Set(jobs.map((job) => job.id)).size).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await submit(key, "nội dung khác")).status).toBe(409);
    await expectBalance(90);
  });

  it("nhiều yêu cầu cùng lúc không tiêu quá số dư", async () => {
    await grant(25);
    const responses = await Promise.all(Array.from({ length: 6 }, () => submit()));
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses).toEqual([202, 202, 402, 402, 402, 402]);
    expect(await responses.find((response) => response.status === 402)?.json()).toMatchObject({
      error: { code: "insufficient_credit" },
    });
    await expectBalance(5);
  });

  it("Queue lỗi thì yêu cầu vẫn được nhận và được gửi lại sau", async () => {
    await grant(100);
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("queue down"));
    const job = await submitted();

    // Các test dùng chung database, nên chỉ đếm số lần gửi job này.
    const sent = () => send.mock.calls.filter(([message]) => message.jobId === job.id).length;

    await sweepJobs(env, db);
    expect(sent()).toBe(1);
    await sweepJobs(env, db, new Date(Date.now() + 6 * 60_000));
    expect(sent()).toBe(2);
  });

  it("từ chối và không giữ credit khi chưa có nhà cung cấp", async () => {
    await grant(100);
    const input = {
      app: await requireApp(db, app),
      userId: (await requireUserByEmail(db, email)).id,
      requestKey: crypto.randomUUID(),
      request: speech(),
    };
    await expect(createJob(env, db, input, {})).rejects.toMatchObject({ code: "invalid_state" });
    await expectBalance(100);
  });

  it("không xem hay tải được job của người khác", async () => {
    await grant(100);
    const job = await submitted();
    await processJob(env, db, job.id);
    const stranger = { Authorization: `Bearer ${await signIn(`${crypto.randomUUID()}@example.com`)}` };
    for (const path of [`/ai/jobs/${job.id}`, `/ai/jobs/${job.id}/result`]) {
      expect((await me(path, { headers: stranger })).status).toBe(404);
      expect((await me(path, { headers: {} })).status).toBe(401);
    }
  });
});

describe("chạy job", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("Queue giao cùng job nhiều lần thì chỉ gọi nhà cung cấp một lần", async () => {
    await grant(100);
    const job = await submitted();
    const fake = providers(async () => output(10));
    await Promise.all([1, 2, 3].map(() => processJob(env, db, job.id, fake)));
    await processJob(env, db, job.id, fake);
    expect(fake.simulated.generate).toHaveBeenCalledTimes(1);
    await expectBalance(90);
  });

  it("trả lại phần không dùng, và không thu quá số đã giữ", async () => {
    await grant(100);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const cheap = await submitted();
    await processJob(env, db, cheap.id, providers(async () => output(4)));
    expect((await getJob(cheap.id)).chargedCredits).toBe(4);
    await expectBalance(96);

    const expensive = await submitted();
    await processJob(env, db, expensive.id, providers(async () => output(50)));
    expect((await getJob(expensive.id)).chargedCredits).toBe(10);
    await expectBalance(86);
  });

  it("nhà cung cấp từ chối thì hoàn đủ", async () => {
    await grant(100);
    const job = await submitted();
    await processJob(env, db, job.id, providers(() => Promise.reject(new ProviderRejected("hết hạn mức"))));
    expect(await getJob(job.id)).toMatchObject({ status: "failed", chargedCredits: 0 });
    await expectBalance(100);
  });

  it("timeout sau khi gửi thì giữ credit, không gọi lại, chờ nhân sự kết luận", async () => {
    await grant(100);
    const job = await submitted();
    const fake = providers(() => Promise.reject(new DOMException("timed out", "TimeoutError")));
    await processJob(env, db, job.id, fake);
    await processJob(env, db, job.id, fake);
    await sweepJobs(env, db, new Date(Date.now() + 60 * 60_000));
    expect(fake.simulated.generate).toHaveBeenCalledTimes(1);
    expect((await getJob(job.id)).status).toBe("needs_review");
    await expectBalance(90);

    const waiting = await admin<AdminAiJob[]>("GET", `/apps/${app}/ai/jobs?status=needs_review`);
    expect(waiting).toMatchObject([{ id: job.id, error: "timed out", user: { email } }]);
    const resolve = `/apps/${app}/ai/jobs/${job.id}/resolve`;
    await admin("POST", `/apps/${await createTestApp()}/ai/jobs/${job.id}/resolve`, { outcome: "refund" }, 404);
    expect(await admin("POST", resolve, { outcome: "refund" })).toMatchObject({ status: "failed", chargedCredits: 0 });
    await admin("POST", resolve, { outcome: "refund" }, 422);
    await expectBalance(100);
  });

  it("nhân sự hoàn credit trước khi kết quả về muộn thì kết quả bị bỏ, không thu lại", async () => {
    await grant(100);
    const job = await submitted();
    const fake = providers(async () => {
      await sweepJobs(env, db, new Date(Date.now() + 21 * 60_000));
      await admin("POST", `/apps/${app}/ai/jobs/${job.id}/resolve`, { outcome: "refund" });
      return output(10);
    });
    await processJob(env, db, job.id, fake);
    expect(await getJob(job.id)).toMatchObject({ status: "failed", chargedCredits: 0, resultUrl: null });
    expect(await env.FILES.head(`ai-results/${job.id}`)).toBeNull();
    await expectBalance(100);
  });

  it("không lưu được file thì chờ kiểm tra, kèm mã yêu cầu của nhà cung cấp", async () => {
    await grant(100);
    const job = await submitted();
    const put = vi.spyOn(env.FILES, "put").mockRejectedValue(new Error("r2 down"));
    await processJob(env, db, job.id, providers(async () => output(10)));
    put.mockRestore();
    const row = await db.select().from(aiJobs).where(eq(aiJobs.id, job.id)).get();
    expect(row).toMatchObject({ status: "needs_review", providerRequestId: "req-1", units: 10 });

    const charged = await admin("POST", `/apps/${app}/ai/jobs/${job.id}/resolve`, { outcome: "charge" });
    expect(charged).toMatchObject({ status: "failed", chargedCredits: 10, resultUrl: null });
    await expectBalance(90);
  });
});
