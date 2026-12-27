import { createMessageBatch } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpProvider, ProviderFault } from "../src/ai/media-provider.ts";
import {
  aiJobs,
  creditAccounts,
  creditEntries,
  mediaAssets,
  mediaOutputs,
  mediaSteps,
  modelApprovals,
  providerCalls,
} from "../src/db/schema/index.ts";
import worker from "../src/index.ts";
import { sweepJobs } from "../src/services/ai-jobs.ts";
import { listMediaOutputs, serveMediaResult } from "../src/services/media.ts";
import { HOUR, privateKey, startAsset, sweepMediaFiles } from "../src/services/media-assets.ts";
import { effectiveCost, verifyCallCost } from "../src/services/media-budget.ts";
import { mediaRuntime } from "../src/services/media-runtime.ts";
import { processMediaJob, sweepMediaJobs } from "../src/services/media-worker.ts";
import fixture from "./fixtures/media.json";
import { call, db, due, job, picture, setup, step, video, wait } from "./media-support.ts";

beforeEach(() => {
  vi.spyOn(env.AI_JOBS, "send").mockResolvedValue(undefined as never);
});
afterEach(() => vi.restoreAllMocks());

describe("ngân sách và giá vốn", () => {
  it.each([{ dailyMicros: 120_000 }, { maxPerMinute: 1 }, { maxConcurrent: 1 }])(
    "chỉ giữ một job khi hai lệnh tranh phần cuối %j",
    async (policy) => {
      const { safety, admit, accountId } = await setup();
      await safety(policy);
      const results = await Promise.allSettled([admit(), admit()]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await db.select().from(aiJobs).where(eq(aiJobs.accountId, accountId))).toHaveLength(1);
      const account = await db.select().from(creditAccounts).where(eq(creditAccounts.id, accountId)).get();
      expect(account?.balance).toBe(1_680_000);
    },
  );

  it("thiếu giá vốn cần trần riêng. Phí muộn phải khớp đúng tài khoản và không cộng hai lần", async () => {
    const { safety, admit, deps, submit, owner, providerAccountId } = await setup();
    const unknown = { estimatedMicros: null };
    await expect(admit(undefined, unknown)).rejects.toThrow();
    await safety({ dailyMicros: 200_000, unknownCostLimitMicros: 180_000 });
    const id = await admit(undefined, unknown);
    submit.mockResolvedValueOnce({ status: "complete", files: [picture()], externalId: "req001" });
    await processMediaJob(env, db, id, deps);
    const row = (await call(id))!;
    expect(row.budgetMicros).toBe(180_000);
    expect(effectiveCost(row)).toEqual({ kind: "unknown", micros: null });
    await expect(admit()).rejects.toThrow();
    const proof = {
      appId: owner.appId,
      providerAccountId,
      callId: row.id,
      externalId: "req001",
      micros: 0,
      source: "provider" as const,
    };
    expect(await verifyCallCost(db, { ...proof, providerAccountId: crypto.randomUUID() })).toBe(false);
    expect(await verifyCallCost(db, proof)).toBe(true);
    expect(await verifyCallCost(db, { ...proof, micros: 1000 })).toBe(false);
    expect(effectiveCost((await call(id))!)).toEqual({ kind: "actual", micros: 0 });
    const next = await admit();
    await processMediaJob(env, db, next, deps);
    expect(effectiveCost((await call(next))!)).toEqual({ kind: "estimate", micros: 120_000 });
    expect((await job(id))?.chargedCredits).toBe(320_000);
  });

  it("chi phí thật thay dự toán khi đã tính phí nhưng thất bại, áp dụng ngoại lệ của core", async () => {
    const { admit, submit, deps, settle, safety } = await setup();
    await safety({ dailyMicros: 340_000 });
    const id = await admit();
    submit.mockResolvedValueOnce({ status: "failed", externalId: "billed", actualMicros: 220_000 });
    await processMediaJob(env, db, id, deps);
    expect(settle.mock.calls[0]?.[1].outcome).toBe("billed_failure");
    expect((await job(id))?.chargedCredits).toBe(80_000);
    expect(effectiveCost((await call(id))!).micros).toBe(220_000);
    await admit();
    await expect(admit()).rejects.toThrow();
  });
});

describe("giao ảnh giả lập và phục hồi", () => {
  it("Queue thật giao trùng vẫn chỉ tạo một tệp, một khoản thu và một số dư khớp sổ", async () => {
    const s = await setup();
    const key = crypto.randomUUID();
    const id = await s.admit(undefined, {}, key);
    await expect(s.admit(undefined, {}, key)).rejects.toThrow();
    vi.spyOn(mediaRuntime, "canSubmit").mockResolvedValue(true);
    vi.spyOn(mediaRuntime, "loadCredential").mockResolvedValue("");
    vi.spyOn(mediaRuntime, "settleManagedJob").mockImplementation(s.settle);
    const batch = createMessageBatch(
      "app-hub-ai-jobs",
      [1, 2].map((i) => ({
        id: String(i),
        timestamp: new Date(),
        attempts: i,
        body: { jobId: id },
      })),
    );
    await worker.queue(batch, env);
    const stored = await job(id);
    expect(stored).toMatchObject({ status: "succeeded", chargedCredits: 320_000 });
    expect(s.settle).toHaveBeenCalledTimes(1);
    const entries = await db.select().from(creditEntries).where(eq(creditEntries.accountId, s.accountId));
    expect(entries.reduce((n, r) => n + r.amount, 0)).toBe(1_680_000);
    expect(entries.filter((e) => e.kind === "settle")).toHaveLength(1);
    const ref = { ...s.owner, jobId: id, index: 0 };
    const resultUrl = env.API_ORIGIN + "/v1/me/apps/" + s.slug + "/ai/jobs/" + id + "/result";
    const outputs = await listMediaOutputs(db, { ...ref, resultUrl });
    expect(outputs).toHaveLength(1);
    expect(outputs[0]?.resultUrl).toBe(resultUrl + "?index=0");
    const result = await serveMediaResult(env, db, ref);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await result.arrayBuffer()).toBase64()).toBe(fixture.data[0]!.b64_json);
    await expect(serveMediaResult(env, db, { ...ref, appId: crypto.randomUUID() })).rejects.toThrow();
    await expect(serveMediaResult(env, db, { ...ref, userId: crypto.randomUUID() })).rejects.toThrow();
    await expect(serveMediaResult(env, db, { ...ref, index: 1 })).rejects.toThrow();
    // Mốc tải do ví chốt. Mốc quét R2 có thể trễ hơn nếu xóa bị lỗi.
    await db
      .update(aiJobs)
      .set({ finishedAt: new Date(0) })
      .where(eq(aiJobs.id, id));
    await db
      .update(mediaOutputs)
      .set({ expiresAt: new Date(0) })
      .where(eq(mediaOutputs.jobId, id));
    await expect(serveMediaResult(env, db, ref)).rejects.toThrow();
    await sweepMediaFiles(env, db);
    expect(await env.FILES.head(stored!.resultKey!)).toBeNull();
    expect(s.settle).toHaveBeenCalledTimes(1);
  });

  it("sau ghi R2 bị ngắt, chỉ xác minh lại tệp đã lưu và thu một lần", async () => {
    const { deps, submit, admit, settle } = await setup();
    const id = await admit();
    const head = env.FILES.head.bind(env.FILES);
    vi.spyOn(env.FILES, "head").mockImplementationOnce(head).mockRejectedValueOnce(new Error("Gián đoạn"));
    await Promise.all([processMediaJob(env, db, id, deps), processMediaJob(env, db, id, deps)]);
    expect((await step(id))?.phase).toBe("fetching");
    expect(settle).toHaveBeenCalledTimes(0);
    await due(id);
    await processMediaJob(env, db, id, deps);
    expect((await job(id))?.status).toBe("succeeded");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("không báo thành công khi thiếu tệp hoặc tệp sai", async () => {
    const { admit, submit, deps, settle } = await setup();
    const multi = { ...fixture.request, input: { ...fixture.request.input, count: 2 } };
    const id = await admit(multi);
    await processMediaJob(env, db, id, deps);
    const broken = await admit();
    submit.mockResolvedValueOnce({
      status: "complete",
      files: [{ mimeType: "image/png", body: new Blob(["x"]).stream() }],
    });
    await processMediaJob(env, db, broken, deps);
    expect((await job(id))?.status).toBe("needs_review");
    expect((await job(broken))?.status).toBe("needs_review");
    expect(settle).not.toHaveBeenCalled();
  });

  it("khôi phục khi Queue mất tin và chạy lại sau lỗi giao dịch ví", async () => {
    const { admit, deps, submit, settle } = await setup();
    const id = await admit();
    const send = vi.mocked(env.AI_JOBS.send);
    send.mockRejectedValueOnce(new Error("Queue tạm dừng"));
    await sweepMediaJobs(env, db);
    await sweepMediaJobs(env, db);
    expect(send.mock.calls.filter(([body]) => body.jobId === id)).toHaveLength(2);
    settle.mockRejectedValueOnce(new Error("Ví tạm dừng"));
    await processMediaJob(env, db, id, deps);
    expect((await step(id))?.phase).toBe("settling");
    await due(id);
    await processMediaJob(env, db, id, deps);
    expect(submit).toHaveBeenCalledTimes(1);
    expect((await job(id))?.status).toBe("succeeded");
  });

  it.each(["mất", "hỏng"])("tệp thứ hai bị %s sau khi xác minh thì không được thu hoặc gửi lại", async (fault) => {
    const { admit, deps, submit, settle, accountId } = await setup();
    const id = await admit({ ...fixture.request, input: { ...fixture.request.input, count: 2 } });
    submit.mockResolvedValueOnce({ status: "complete", files: [picture(), picture()] });
    settle.mockRejectedValueOnce(new Error("Ví tạm dừng"));
    await processMediaJob(env, db, id, deps);
    expect(await step(id)).toMatchObject({ phase: "settling", outcome: "success" });
    const key = "ai-private/outputs/" + id + "/1";
    await db
      .update(mediaOutputs)
      .set({ expiresAt: new Date(0) })
      .where(eq(mediaOutputs.jobId, id));
    await db
      .update(mediaSteps)
      .set({ nextAt: new Date(0), deadline: new Date(0) })
      .where(eq(mediaSteps.jobId, id));
    if (fault === "mất") await env.FILES.delete(key);
    else await env.FILES.put(key, "không phải ảnh", { httpMetadata: { contentType: "image/png" } });
    await processMediaJob(env, db, id, deps);
    await processMediaJob(env, db, id, deps);
    expect(await job(id)).toMatchObject({ status: "needs_review", chargedCredits: null });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    const entries = await db.select().from(creditEntries).where(eq(creditEntries.accountId, accountId));
    expect(entries.filter((e) => e.kind === "settle")).toHaveLength(0);
    await sweepMediaFiles(env, db);
    expect(await env.FILES.head("ai-private/outputs/" + id + "/0")).not.toBeNull();
  });
});

describe("dọn tệp độc lập theo lô", () => {
  it("hủy phần đầu lỗi không cản dọn phiên kế tiếp hoặc kết quả, không lặp ngay", async () => {
    const { admit, deps, owner } = await setup();
    const id = await admit();
    await processMediaJob(env, db, id, deps);
    const key = (await job(id))!.resultKey!;
    const start = () =>
      startAsset(env, db, { ...owner, fileName: "test.png", sizeBytes: 68, mimeType: "image/png" }, async () => {});
    const a = await start(),
      b = await start();
    await db
      .update(mediaAssets)
      .set({ expiresAt: new Date(0) })
      .where(eq(mediaAssets.id, a.id));
    const resume = env.FILES.resumeMultipartUpload.bind(env.FILES);
    const abort = vi.fn(async () => {
      throw new Error("Không thể hủy tạm thời");
    });
    const stub = vi.spyOn(env.FILES, "resumeMultipartUpload").mockImplementation((key, uploadId) => {
      if (key === privateKey(a.id)) return { key, uploadId, abort, uploadPart: vi.fn(), complete: vi.fn() };
      return resume(key, uploadId);
    });
    const now = Date.now() + 8 * 24 * HOUR;
    const row = (id: string) => db.select().from(mediaAssets).where(eq(mediaAssets.id, id)).get();
    await sweepMediaFiles(env, db, new Date(now));
    expect(await row(a.id)).toMatchObject({ state: "deleting" });
    expect(await row(b.id)).toBeUndefined();
    expect(await env.FILES.head(key)).toBeNull();
    await sweepMediaFiles(env, db, new Date(now + 1));
    expect(abort).toHaveBeenCalledTimes(1);
    await sweepMediaFiles(env, db, new Date(now + HOUR));
    expect(abort).toHaveBeenCalledTimes(2);
    stub.mockRestore();
    await sweepMediaFiles(env, db, new Date(now + 2 * HOUR));
    expect(await row(a.id)).toBeUndefined();
  });

  it("lỗi xóa sau khi hủy 16 phiên không chặn người tiếp theo hoặc hủy lại cùng phiên", async () => {
    const a = await setup(),
      b = await setup();
    const start = (owner: typeof a.owner) =>
      startAsset(env, db, { ...owner, fileName: "test.png", sizeBytes: 68, mimeType: "image/png" }, async () => {});
    const keys = new Set<string>();
    for (let i = 0; i < 16; i++) keys.add(privateKey((await start(a.owner)).id));
    const last = await start(b.owner);
    await db
      .update(mediaAssets)
      .set({ expiresAt: new Date(0) })
      .where(eq(mediaAssets.appId, a.owner.appId));
    await db
      .update(mediaAssets)
      .set({ expiresAt: new Date(1) })
      .where(eq(mediaAssets.id, last.id));
    const remove = env.FILES.delete.bind(env.FILES);
    const resume = vi.spyOn(env.FILES, "resumeMultipartUpload");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stub = vi.spyOn(env.FILES, "delete").mockImplementation(async (key) => {
      if (typeof key === "string" && keys.has(key)) throw new Error("Thử lỗi xóa");
      return remove(key);
    });
    const now = Date.now();
    const pending = () => db.select().from(mediaAssets).where(eq(mediaAssets.appId, a.owner.appId));
    const other = () => db.select().from(mediaAssets).where(eq(mediaAssets.id, last.id)).get();
    await sweepMediaFiles(env, db, new Date(now));
    expect(warning).toHaveBeenCalledWith({ message: "Chưa dọn được một số tệp AI", inputs: 16, outputs: 0 });
    expect((await pending()).filter((row) => row.state === "deleting" && !row.uploadId)).toHaveLength(16);
    expect(await other()).toBeTruthy();
    await sweepMediaFiles(env, db, new Date(now + 1));
    expect(await other()).toBeUndefined();
    stub.mockRestore();
    await sweepMediaFiles(env, db, new Date(now + HOUR));
    expect(await pending()).toHaveLength(0);
    expect(resume.mock.calls.filter(([key]) => keys.has(key))).toHaveLength(16);
  });

  it("32 lỗi xóa liên tiếp không cho tải lại hoặc chặn kết quả thứ 33", async () => {
    const { admit, deps, owner, accountId } = await setup();
    const id = await admit();
    await processMediaJob(env, db, id, deps);
    const key = (await job(id))!.resultKey!;
    const keys = [key];
    await db
      .update(aiJobs)
      .set({ finishedAt: new Date(0) })
      .where(eq(aiJobs.id, id));
    await db
      .update(mediaOutputs)
      .set({ expiresAt: new Date(1) })
      .where(eq(mediaOutputs.jobId, id));
    for (let i = 1; i <= 32; i++) {
      const jobId = crypto.randomUUID();
      const output = "ai-private/outputs/" + jobId + "/0";
      keys.push(output);
      await db.batch([
        db
          .insert(aiJobs)
          .values({
            id: jobId,
            accountId,
            requestKey: crypto.randomUUID(),
            request: { capability: "image.generate.v1", input: { prompt: "Thử" } },
            provider: "simulated",
            creditsPer1000: 0,
            heldCredits: 0,
            chargedCredits: 0,
            status: "failed",
            finishedAt: new Date(0),
          }),
        db.insert(mediaOutputs).values({ jobId, position: 0, key: output, expiresAt: new Date(i + 1) }),
      ]);
    }
    const last = keys[32]!;
    await env.FILES.put(last, "x");
    const remove = env.FILES.delete.bind(env.FILES);
    const stub = vi.spyOn(env.FILES, "delete").mockImplementation(async (k) => {
      if (typeof k === "string" && keys.includes(k) && k !== last) throw new Error("R2 tạm dừng");
      return remove(k);
    });
    const now = Date.now();
    await sweepMediaFiles(env, db, new Date(now));
    expect(stub).toHaveBeenCalledTimes(32);
    expect(await env.FILES.head(key)).not.toBeNull();
    await expect(serveMediaResult(env, db, { ...owner, jobId: id, index: 0 })).rejects.toThrow();
    await sweepMediaFiles(env, db, new Date(now + 1));
    expect(stub).toHaveBeenCalledTimes(33);
    expect(await env.FILES.head(last)).toBeNull();
    stub.mockRestore();
    await sweepMediaFiles(env, db, new Date(now + HOUR));
    expect(await env.FILES.head(key)).toBeNull();
    expect(await db.select().from(mediaOutputs).where(eq(mediaOutputs.jobId, id))).toHaveLength(0);
  });
});

describe("đảm bảo không gửi lệnh tính phí lần hai", () => {
  it.each([408, 429, 500, 503])("HTTP %i sau POST chuyển đối soát và giữ nguyên", async (status) => {
    const { admit, deps, settle } = await setup();
    const id = await admit(fixture.request, { provider: "vilao", model: "gpt-image-2" });
    const transport = vi.fn<typeof fetch>(
      async () => new Response(null, { status, headers: { "x-request-id": "remote-unclear" } }),
    );
    const test = {
      ...deps,
      provider: () =>
        httpProvider(
          {
            provider: "vilao",
            model: "gpt-image-2",
            providerAccountId: crypto.randomUUID(),
            apiKey: crypto.randomUUID(),
          },
          transport,
        ),
    };
    await Promise.all([processMediaJob(env, db, id, test), processMediaJob(env, db, id, test)]);
    await processMediaJob(env, db, id, test);
    expect((await job(id))?.status).toBe("needs_review");
    expect(transport).toHaveBeenCalledTimes(1);
    expect((await call(id))?.externalId).toBe("remote-unclear");
    expect(settle).not.toHaveBeenCalled();
  });

  it("Worker chết khi đang gửi, mã ngoài chưa được lưu", async () => {
    const { deps, admit, submit, settle } = await setup();
    const id = await admit();
    await db
      .update(mediaSteps)
      .set({ phase: "submitting", lease: crypto.randomUUID() })
      .where(eq(mediaSteps.jobId, id));
    await db.update(providerCalls).set({ submittedAt: new Date() }).where(eq(providerCalls.jobId, id));
    await processMediaJob(env, db, id, deps);
    expect((await job(id))?.status).toBe("needs_review");
    expect(submit).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("giữ mã phản hồi miễn phí và chỉ lặp quyết toán khi ví bị gián đoạn", async () => {
    const { admit, submit, settle, deps, poll } = await setup();
    const id = await admit();
    submit.mockRejectedValueOnce(new ProviderFault("unbilled", "declined-01"));
    settle.mockRejectedValueOnce(new Error("Ví tạm dừng"));
    await processMediaJob(env, db, id, deps);
    expect(await step(id)).toMatchObject({ phase: "settling", outcome: "unbilled" });
    expect(await call(id)).toMatchObject({ actualMicros: 0, externalId: "declined-01" });
    await due(id);
    await processMediaJob(env, db, id, deps);
    expect(await job(id)).toMatchObject({ status: "failed", chargedCredits: 0 });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(poll).not.toHaveBeenCalled();
  });

  it("mất kết nối khi gửi, bị từ chối trước tính phí và khóa bị tắt được phân biệt", async () => {
    const { admit, submit, settle, deps, canSubmit } = await setup();
    const lost = await admit();
    submit.mockRejectedValueOnce(new Error("Mất kết nối"));
    await processMediaJob(env, db, lost, deps);
    expect((await job(lost))?.status).toBe("needs_review");
    const unbilled = await admit();
    submit.mockRejectedValueOnce(new ProviderFault("unbilled"));
    await processMediaJob(env, db, unbilled, deps);
    const locked = await admit();
    canSubmit.mockResolvedValue(false);
    await processMediaJob(env, db, locked, deps);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(settle.mock.calls.map((c) => c[1].outcome)).toEqual(["unbilled", "unsubmitted"]);
    expect(effectiveCost((await call(locked))!).kind).toBe("not_submitted");
  });

  it("đổi khóa, đổi mặc định, quét sau 20 phút, tắt khẩn và lỗi đọc chỉ lặp GET", async () => {
    const s = await setup();
    const { admit, submit, poll, fetch, loadCredential, safety, deps, provider } = s;
    const id = await admit(video, { model: "old", credentialVersion: "v1" });
    const queued = await admit(undefined, { credentialVersion: "v1" });
    submit.mockResolvedValueOnce(wait);
    await processMediaJob(env, db, id, deps);
    expect((await call(id))?.externalId).toBe(wait.externalId);
    await sweepJobs(env, db, new Date(Date.now() + HOUR));
    expect((await job(id))?.status).toBe("running");
    await safety({ paused: true });
    await expect(admit()).rejects.toThrow();
    s.canSubmit.mockResolvedValue(false);
    loadCredential.mockResolvedValue(crypto.randomUUID());
    poll.mockRejectedValueOnce(new ProviderFault("read")).mockResolvedValueOnce(wait);
    fetch.mockRejectedValueOnce(new ProviderFault("read"));
    for (let n = 0; n < 4; n++) {
      await due(id);
      await processMediaJob(env, db, id, deps);
    }
    expect((await job(id))?.status).toBe("succeeded");
    expect(poll.mock.calls.map(([value]) => value)).toEqual(Array(3).fill(wait.externalId));
    expect(fetch.mock.calls.map(([value]) => value)).toEqual(Array(2).fill(wait.externalId));
    for (const args of loadCredential.mock.calls) {
      expect(args[2].providerAccountId).toBe(s.providerAccountId);
    }
    expect(provider.mock.calls.every((c) => c[1].model === "old")).toBe(true);
    await safety();
    s.canSubmit.mockResolvedValue(true);
    await processMediaJob(env, db, queued, deps);
    expect((await job(queued))?.chargedCredits).toBe(0);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(s.settle.mock.calls.map((c) => c[1].outcome)).toEqual(["success", "unsubmitted"]);
  });

  it("hết hạn chưa rõ kết quả giữ tiền chờ xác minh", async () => {
    const { admit, deps, submit, settle } = await setup();
    const id = await admit(video);
    submit.mockResolvedValueOnce(wait);
    await processMediaJob(env, db, id, deps);
    await db
      .update(mediaSteps)
      .set({ deadline: new Date(0), nextAt: new Date(0) })
      .where(eq(mediaSteps.jobId, id));
    await processMediaJob(env, db, id, deps);
    expect((await job(id))?.status).toBe("needs_review");
    expect(settle).not.toHaveBeenCalled();
  });
});

describe("cách gọi của model", () => {
  const mapping = { style: "chat_image", size: "ratio", sendQuality: false, fixedDuration: false } as const;
  const request = { capability: "image.generate.v1", input: { prompt: "Cửa sổ", aspectRatio: "1:1" } };

  it("job gửi theo đúng cách gọi đã chụp lại lúc nhận", async () => {
    const { admit, deps, submit, provider } = await setup();
    const id = await admit(request, { provider: "vilao", model: "anh-1", mapping });
    await processMediaJob(env, db, id, deps);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls[0]![1]).toMatchObject({ model: "anh-1", mapping });
    expect((await job(id))?.status).toBe("succeeded");
  });

  it("cách gọi chưa được duyệt thì không gửi", async () => {
    const { admit, deps, submit, providerAccountId } = await setup();
    const id = await admit(request, { provider: "vilao", model: "anh-1", mapping });
    await db
      .update(modelApprovals)
      .set({ mapping: "" })
      .where(eq(modelApprovals.providerAccountId, providerAccountId));
    await processMediaJob(env, db, id, deps);
    expect(submit).not.toHaveBeenCalled();
  });
});
