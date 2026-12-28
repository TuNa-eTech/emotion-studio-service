import { env } from "cloudflare:workers";
import {
  type AiAccess,
  type AiJob,
  type AiQuote,
  type AiRequest,
  type Connection,
  type CreditEntry,
  type StudioCatalog,
  type StudioModel,
  type StudioSettings,
  type StudioVersion,
  type WalletReport,
  type TrialPolicy,
} from "@app-hub/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client.ts";
import { aiJobs, aiQuotes, creditLots, deniedIntents, jobAllocations, studioAudit } from "../src/db/schema/index.ts";
import { processJob, sweepJobs } from "../src/services/ai-jobs.ts";
import { requireApp } from "../src/services/apps.ts";
import { ensureAccount } from "../src/services/credits.ts";
import { requireUserByEmail } from "../src/services/licenses.ts";
import { media } from "../src/services/media-port.ts";
import { paidGrantStatements } from "../src/services/paid-credits.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { settleManagedJob } from "../src/services/settlement.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";

const db = createDb(env.DB);
let slug: string, appId: string, email: string, accountId: string, token: string, connection: string;
const reason = "Kiểm tra";
const video: AiRequest = {
  capability: "video.generate.v1",
  input: { prompt: "Sáng sớm", durationMs: 5000, includeAudio: true },
};
const image: AiRequest = { capability: "image.generate.v1", input: { prompt: "Mưa" } };
const speech: AiRequest = { capability: "speech.generate.v1", input: { text: "Chào", voice: "test" } };
const trial: TrialPolicy = { enabled: true, credits: 400_000, limits: { image: 5, video: 1, audio: 10 } };
const userPath = () => "/v1/me/apps/" + slug;
const path = () => "/apps/" + slug + "/ai";

async function me<T>(suffix: string, body?: unknown, status = 200, auth = token, base = userPath()) {
  const response = await publicFetch(base + suffix, {
    headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
    ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
  });
  const json = await response.json();
  expect(response.status, JSON.stringify(json)).toBe(status);
  return json as T;
}
const access = () => me<AiAccess>("/ai/access");
const license = (plan: string) =>
  admin<{ id: string }>("POST", "/apps/" + slug + "/licenses", { email, plan, expiresAt: null }, 201);
const audit = () => admin<WalletReport>("POST", path() + "/wallets/audit", {});
const quote = (request: AiRequest = video, requestKey?: string) => me<AiQuote>("/ai/quotes", { request, requestKey });
const submit = (request: AiRequest, q: AiQuote, requestKey: string = crypto.randomUUID()) =>
  me<AiJob>("/ai/jobs", { request, quoteId: q.quoteId, requestKey }, 202);
const start = (job: AiJob) =>
  db.update(aiJobs).set({ status: "running", startedAt: new Date() }).where(eq(aiJobs.id, job.id));

function model(overrides: Partial<StudioModel> = {}): StudioModel {
  return {
    providerAccountId: connection,
    model: "fixture",
    quality: "Standard",
    enabled: true,
    evidence: "Thử cục bộ",
    capability: "video.generate.v1",
    isDefault: true,
    allowAudio: true,
    roles: ["first"],
    maxReferences: 1,
    maxCount: 1,
    aspectRatios: [],
    resolutions: [],
    durationsMs: [5000],
    refundPercent: null,
    price: { unit: "request", per: 1, manualCredits: 320_000, costMicros: 400_000, formula: null },
    ...overrides,
  };
}

const catalog = (m: StudioModel = model()): StudioCatalog => ({
  enabled: true,
  formula: { method: "margin", basisPoints: 2000 },
  creditsPerUsd: 200_000,
  providerRefunds: [],
  models: [m],
});
const publishCatalog = (value = catalog()) => publish({ scope: "catalog", value });
const publishTrial = (value = trial) => publish({ scope: "trial", value });
type State = { revision: number; draft: StudioVersion; published: StudioVersion };
async function publish(settings: StudioSettings) {
  const p = path() + "/settings/" + settings.scope;
  const { revision } = await admin<State>("GET", p);
  const draft = await admin<State>("PUT", p, { settings, reason, revision });
  return admin<State>("POST", p + "/publish", { reason, revision: draft.revision, version: draft.draft.id });
}

async function paid(pro: number, topup = 0) {
  const grant = (amount: number, kind: "pro" | "topup") =>
    paidGrantStatements(db, {
      accountId,
      orderKey: crypto.randomUUID(),
      amount,
      valueCents: 999,
      offerVersion: "v1",
      kind,
      ...(kind === "pro" && {
        period: {
          subscriptionKey: crypto.randomUUID(),
          startsAt: new Date(Date.now() - 5000),
          endsAt: new Date(Date.now() + 60000),
        },
      }),
    });
  await db.batch([...grant(pro, "pro"), ...(topup ? grant(topup, "topup") : [])]);
}
beforeEach(async () => {
  slug = await createTestApp();
  appId = (await requireApp(db, slug)).id;
  email = crypto.randomUUID() + "@example.com";
  token = await signIn(email);
  accountId = (await ensureAccount(db, appId, (await requireUserByEmail(db, email)).id)).id;
  connection = (
    await admin<Connection>("POST", path() + "/connections", { provider: "simulated", label: "Test", reason }, 201)
  ).id;
  vi.spyOn(env.AI_JOBS, "send").mockResolvedValue(undefined as never);
  vi.spyOn(media, "supportsMedia").mockImplementation((ctx) => ctx.provider === "simulated" && ctx.model === "fixture");
  vi.spyOn(media, "reserveMediaStatements").mockImplementation((d, { appId, jobId }) => [
    d.insert(studioAudit).values({ appId, action: "test.reserve", actor: "test", subject: jobId, reason }),
  ]);
});
afterEach(() => vi.restoreAllMocks());

it("Free, Trial mặc định khóa, hạn mức 0 và quyền của ứng dụng khác", async () => {
  expect(await me("/ai/catalog")).toEqual({ items: [] });
  expect(await access()).toMatchObject({ plan: "free", enabled: false });
  await publishCatalog();
  expect(await me("/ai/quotes", { request: video }, 403)).toMatchObject({ error: { code: "plan_required" } });
  await me("/ai/jobs", { request: video, requestKey: crypto.randomUUID(), quoteId: crypto.randomUUID() }, 403);
  await license("trial");
  for (const request of [image, video, speech]) {
    expect(await me("/ai/quotes", { request }, 403)).toMatchObject({ error: { code: "trial_disabled" } });
  }
  await publishTrial({ ...trial, limits: { ...trial.limits, video: 0 } });
  expect(await me("/ai/quotes", { request: video }, 429)).toMatchObject({
    error: { kind: "video", used: 0, held: 0, limit: 0 },
  });
  const other = "/v1/me/apps/" + (await createTestApp());
  expect(await me("/ai/access", undefined, 200, token, other)).toMatchObject({ plan: "free", availableCredits: 0 });
  expect(media.reserveMediaStatements).not.toHaveBeenCalled();
});

it("hai thiết bị tranh credit và trả đúng số thiếu, không ghi ý định cho lượt xem", async () => {
  await paid(500_000);
  await publishCatalog();
  const [a, b] = await Promise.all([quote(), quote()]);
  const responses = await Promise.all(
    [a, b].map((q) =>
      publicFetch(userPath() + "/ai/jobs", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ quoteId: q.quoteId, requestKey: crypto.randomUUID(), request: video }),
      }),
    ),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([202, 402]);
  const denied = {
    error: { code: "insufficient_credit", requiredCredits: 320000, availableCredits: 180000, shortfallCredits: 140000 },
  };
  expect(await responses.find((r) => r.status === 402)!.json()).toMatchObject(denied);
  expect(await me("/ai/quotes", { request: video }, 402)).toMatchObject(denied);
  const intent = { request: video, requestKey: crypto.randomUUID(), preflight: true };
  for (let i = 0; i < 2; i++) expect(await me("/ai/quotes", intent, 402)).toMatchObject(denied);
  expect(await db.select().from(deniedIntents).where(eq(deniedIntents.accountId, accountId))).toHaveLength(2);
  expect(
    await db
      .select()
      .from(studioAudit)
      .where(and(eq(studioAudit.appId, appId), eq(studioAudit.action, "test.reserve"))),
  ).toHaveLength(1);
  expect(env.AI_JOBS.send).toHaveBeenCalledTimes(1);
  expect(await audit()).toMatchObject({ ledger: 180000, held: 320000, exceptions: [] });
});

it("không giữ hay gọi bên ngoài khi thiếu đúng 120.000, không lấy báo giá thử để tạo", async () => {
  await paid(200000);
  await publishCatalog();
  const preflight = {
    request: video,
    preflight: true,
    plannedAssets: [{ role: "first", mimeType: "image/png", sizeBytes: 300 }],
  };
  expect(await me("/ai/quotes", preflight, 402)).toMatchObject({
    error: { requiredCredits: 320000, availableCredits: 200000, shortfallCredits: 120000 },
  });
  await paid(120000);
  const q = await me<AiQuote>("/ai/quotes", preflight);
  await me("/ai/jobs", { request: video, requestKey: crypto.randomUUID(), quoteId: q.quoteId }, 409);
  expect(media.reserveMediaStatements).not.toHaveBeenCalled();
  const job = await submit(video, await quote());
  expect(job.heldCredits).toBe(320000);
  expect(await access()).toMatchObject({ availableCredits: 0, heldCredits: 320000 });
});

it("hai thiết bị tranh lượt Trial, tắt và mở lại không làm mới lượt hay định mức", async () => {
  await license("trial");
  await publishTrial({ ...trial, credits: 900_000 });
  const models = [
    model(),
    model({ capability: "image.generate.v1", allowAudio: false, roles: [], maxReferences: 0, durationsMs: [] }),
    model({ capability: "speech.generate.v1", allowAudio: false, roles: [], maxReferences: 0, durationsMs: [] }),
  ];
  await publishCatalog({ ...catalog(), models });
  const [a, b] = await Promise.all([quote(), quote()]);
  expect((await access()).quotas.every((q) => q.held + q.used === 0)).toBe(true);
  const responses = await Promise.all(
    [a, b].map((q) =>
      publicFetch(userPath() + "/ai/jobs", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ quoteId: q.quoteId, requestKey: crypto.randomUUID(), request: video }),
      }),
    ),
  );
  expect(responses.map((r) => r.status).sort()).toEqual([202, 429]);
  const job = (await responses.find((r) => r.status === 202)!.json()) as AiJob;
  expect(await responses.find((r) => r.status === 429)!.json()).toMatchObject({
    error: { code: "trial_quota_exhausted", kind: "video", held: 1, limit: 1 },
  });
  await publishTrial({ ...trial, enabled: false });
  await me("/ai/quotes", { request: video }, 403);
  await publishTrial({ ...trial, limits: { ...trial.limits, video: 9 } });
  const state = await access();
  expect(state.availableCredits).toBe(580000);
  expect(state.quotas.find((q) => q.kind === "video")).toMatchObject({ limit: 1, held: 1 });
  expect(state.quotas.find((q) => q.kind === "audio")).toMatchObject({ used: 0, held: 0 });
  await quote(image);
  await quote(speech);
  await start(job);
  await settleManagedJob(db, { jobId: job.id, outcome: "unbilled" });
  expect((await access()).availableCredits).toBe(900000);
  const second = await submit(video, await quote());
  await start(second);
  await settleManagedJob(db, { jobId: second.id, outcome: "success", resultKey: "internal" });
  expect((await access()).quotas.find((q) => q.kind === "video")).toMatchObject({ used: 1, held: 0 });
  await me("/ai/quotes", { request: video }, 429);
  expect((await audit()).exceptions).toEqual([]);
});

it("ưu tiên truy vấn trùng trước quyền, giá, tệp và nhà cung cấp sau khi mất phản hồi", async () => {
  await paid(600_000);
  await publishCatalog(catalog(model({ refundPercent: 75 })));
  const q = await quote();
  const requestKey = crypto.randomUUID();
  const [a, b] = await Promise.all([submit(video, q, requestKey), submit(video, q, requestKey)]);
  expect(a.id).toBe(b.id);
  expect(env.AI_JOBS.send).toHaveBeenCalledTimes(1);
  await publishCatalog(catalog(model({ price: { ...model().price, manualCredits: 350000 } })));
  await me("/ai/jobs", { requestKey: crypto.randomUUID(), quoteId: q.quoteId, request: video }, 409);
  await publishCatalog({ ...catalog(), enabled: false });
  vi.mocked(media.supportsMedia).mockImplementation(() => {
    throw new Error("Không tra adapter");
  });
  expect(await submit(video, q, requestKey)).toEqual(a);
  expect(await me("/ai/jobs?requestKey=" + requestKey)).toEqual(a);
  const stranger = await signIn(crypto.randomUUID() + "@example.com");
  await me("/ai/jobs?requestKey=" + requestKey, undefined, 404, stranger);
  expect(await me("/ai/jobs", { requestKey, quoteId: q.quoteId, request: image }, 409)).toMatchObject({
    error: { code: "request_key_conflict" },
  });
  await me("/ai/jobs/" + a.id, undefined, 404, stranger);
  await processJob(env, db, a.id);
  await sweepJobs(env, db, new Date(Date.now() + 30 * 60_000));
  expect(await me("/ai/jobs/" + a.id)).toMatchObject({ status: "queued", heldCredits: 320000, refundPercent: 75 });
  await start(a);
  await settleManagedJob(db, { jobId: a.id, outcome: "billed_failure" });
  expect(await me("/ai/jobs/" + a.id)).toMatchObject({
    status: "failed",
    chargedCredits: 80000,
    refundedCredits: 240000,
  });
});

it("sai chủ tệp, đổi tệp, hết hạn báo giá, lặp khóa với tệp đã hết hạn", async () => {
  await paid(900_000);
  await publishCatalog();
  const assetId = crypto.randomUUID();
  const request = {
    capability: "video.generate.v1" as const,
    input: { prompt: "Sáng", durationMs: 5000, assets: [{ role: "first" as const, assetId }] },
  };
  const file = {
    assetId,
    role: "first" as const,
    mimeType: "image/png",
    sizeBytes: 500,
    width: 1,
    height: 1,
    durationMs: null,
    hasAudio: false,
  };
  const verify = vi
    .spyOn(media, "validateMediaAssets")
    .mockResolvedValue([{ ...file, expiresAt: new Date(Date.now() + 60000).toISOString() }]);
  verify.mockResolvedValueOnce([
    { ...file, assetId: crypto.randomUUID(), expiresAt: new Date(Date.now() + 60000).toISOString() },
  ]);
  await me("/ai/quotes", { request }, 422);
  const q = await quote(request);
  const requestKey = crypto.randomUUID();
  await me("/ai/jobs", { requestKey, quoteId: q.quoteId, request: video }, 409);
  await db
    .update(aiQuotes)
    .set({ expiresAt: new Date(1) })
    .where(eq(aiQuotes.id, q.quoteId));
  await me("/ai/jobs", { requestKey, quoteId: q.quoteId, request }, 409);
  const q2 = await quote(request);
  const job = await submit(request, q2, requestKey);
  verify.mockResolvedValue([{ ...file, expiresAt: new Date(1).toISOString() }]);
  expect((await submit(request, q2, requestKey)).id).toBe(job.id);
  await me("/ai/quotes", { request }, 422);
});

it("lỗi ràng buộc trong outbox hoàn tác job, credit, lượt và cho phép dùng lại mã", async () => {
  await license("trial");
  await publishTrial();
  await publishCatalog();
  const requestKey = crypto.randomUUID(),
    q = await quote();
  vi.mocked(media.reserveMediaStatements).mockImplementationOnce((d) => [
    d
      .update(creditLots)
      .set({ remaining: sql`-1` })
      .where(eq(creditLots.accountId, accountId)),
  ]);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await me("/ai/jobs", { requestKey, quoteId: q.quoteId, request: video }, 500)).toMatchObject({
    error: { code: "internal" },
  });
  expect(JSON.stringify(error.mock.calls)).not.toContain("Sáng");
  expect(await access()).toMatchObject({ heldCredits: 0, availableCredits: 400000 });
  expect((await access()).quotas.every((q) => q.held === 0)).toBe(true);
  expect(env.AI_JOBS.send).not.toHaveBeenCalled();
  await submit(video, q, requestKey);
  expect(env.AI_JOBS.send).toHaveBeenCalledTimes(1);
});

it("thu thật, trả dư đúng nguồn, điều chỉnh qua kỳ và chống kết quả muộn", async () => {
  await paid(120000, 200000);
  const m = model({ price: { unit: "output_ms", per: 5000, manualCredits: 320000, costMicros: null, formula: null } });
  await publishCatalog(catalog(m));
  const job = await submit(video, await quote());
  await start(job);
  await expect(settleManagedJob(db, { jobId: job.id, outcome: "success" })).rejects.toMatchObject({
    code: "invalid_state",
  });
  const settle = () => settleManagedJob(db, { jobId: job.id, outcome: "success", units: 3125, resultKey: "file" });
  expect((await Promise.all([settle(), settle()])).filter(Boolean)).toHaveLength(1);
  const parts = await db
    .select()
    .from(jobAllocations)
    .where(eq(jobAllocations.jobId, job.id))
    .orderBy(jobAllocations.ordinal);
  expect(parts.map((p) => p.charged)).toEqual([120000, 80000]);
  expect(await access()).toMatchObject({ heldCredits: 0, availableCredits: 120000 });
  await db
    .update(creditLots)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(and(eq(creditLots.accountId, accountId), eq(creditLots.source, "pro")));
  await license("pro");
  const adjust = path() + "/jobs/" + job.id + "/adjustments";
  const body = { requestKey: crypto.randomUUID(), reason, amount: 200000 };
  for (let i = 0; i < 2; i++)
    expect(await admin("POST", adjust, body)).toMatchObject({ chargedCredits: 0, refundedCredits: 320000 });
  await admin("POST", adjust, { ...body, requestKey: crypto.randomUUID(), amount: 1 }, 422);
  expect(await settle()).toBe(false);
  expect(await access()).toMatchObject({
    periodCredits: 0,
    topUpCredits: 200000,
    expiredCredits: 120000,
    availableCredits: 200000,
  });
  expect((await audit()).exceptions).toEqual([]);
  const page = await me<CreditEntry[]>("/credits/entries?limit=2");
  expect(page.map((e) => [e.kind, e.amount])).toEqual([
    ["expire", -120000],
    ["adjustment", 200000],
  ]);
  const previous = await me<CreditEntry[]>("/credits/entries?before=" + page[1]!.id);
  expect(previous[0]!.kind).toBe("settle");
});

it.each([0, 75, 100])("đối soát chỉ một lần, hoàn %i phần trăm và không tự thu lại", async (percent) => {
  await paid(320000);
  await publishCatalog(catalog(model({ refundPercent: percent })));
  const job = await submit(video, await quote());
  await db.update(aiJobs).set({ status: "needs_review" }).where(eq(aiJobs.id, job.id));
  const resolve = path() + "/jobs/" + job.id + "/resolve";
  await admin("POST", resolve, { outcome: "charge" }, 422);
  const body = { outcome: "billed_failure", reason };
  expect(await admin("POST", resolve, body)).toMatchObject({
    status: "failed",
    chargedCredits: 320000 - 3200 * percent,
  });
  await admin("POST", resolve, body, 422);
  expect(await settleManagedJob(db, { jobId: job.id, outcome: "success", resultKey: "late" })).toBe(false);
  expect((await access()).availableCredits).toBe(3200 * percent);
});

it("đầu ra theo chỉ số và chỉ người tạo được xem", async () => {
  await paid(320000);
  await publishCatalog();
  const job = await submit(video, await quote());
  await start(job);
  await settleManagedJob(db, { jobId: job.id, outcome: "success", resultKey: "private", units: 2 });
  const get = vi
    .spyOn(media, "listMediaOutputs")
    .mockResolvedValue([{ index: 0, kind: "video", mimeType: "video/mp4", resultUrl: "https://example.org/test" }]);
  const serve = vi.spyOn(media, "serveMediaResult").mockResolvedValue(new Response("test"));
  const done = await me<AiJob>("/ai/jobs/" + job.id);
  expect(done.outputs?.[0]?.resultUrl).toBe(done.resultUrl + "?index=0");
  expect(done.chargedCredits).toBe(320000);
  expect(get).toHaveBeenCalledTimes(1);
  const stranger = await signIn(crypto.randomUUID() + "@example.com");
  await me("/ai/jobs/" + job.id + "/result?index=0", undefined, 404, stranger);
  expect(serve).not.toHaveBeenCalled();
  const file = await publicFetch(done.outputs![0]!.resultUrl, { headers: { Authorization: "Bearer " + token } });
  expect(await file.text()).toBe("test");
  expect(serve.mock.calls[0]![2]).toMatchObject({ appId, jobId: job.id, index: 0 });
});

it("hoàn sau khi hết kỳ chỉ bảo lưu đúng 80.000 nạp, không chuyển credit Pro sang tháng mới", async () => {
  await paid(120000, 80000);
  await publishCatalog(catalog(model({ price: { ...model().price, manualCredits: 200000 } })));
  const job = await submit(video, await quote());
  const before = await me<CreditEntry[]>("/credits/entries");
  expect(before[0]!.allocations).toMatchObject([
    { source: "pro", held: 120000 },
    { source: "topup", held: 80000 },
  ]);
  await db
    .update(creditLots)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(and(eq(creditLots.accountId, accountId), eq(creditLots.source, "pro")));
  const manual = await license("pro");
  await start(job);
  await settleManagedJob(db, { jobId: job.id, outcome: "billed_failure" });
  expect(await access()).toMatchObject({
    availableCredits: 80000,
    heldCredits: 0,
    expiredCredits: 120000,
    periodCredits: 0,
  });
  const after = await me<CreditEntry[]>("/credits/entries");
  expect(after.slice(0, 2).map((e) => [e.kind, e.amount, e.balanceAfter])).toEqual([
    ["expire", -120000, 80000],
    ["settle", 200000, 200000],
  ]);
  await admin("PATCH", "/apps/" + slug + "/licenses/" + manual.id, { status: "revoked" });
  expect(await access()).toMatchObject({ plan: "free", lockedCredits: 80000, availableCredits: 0 });
  await admin("PATCH", "/apps/" + slug + "/licenses/" + manual.id, { status: "active", plan: "trial" });
  await publishTrial({ ...trial, credits: 150000 });
  expect(await access()).toMatchObject({ plan: "trial", lockedCredits: 80000, availableCredits: 150000 });
  expect(await me("/ai/quotes", { request: video }, 402)).toMatchObject({
    error: { availableCredits: 150000, shortfallCredits: 50000 },
  });
  await admin("PATCH", "/apps/" + slug + "/licenses/" + manual.id, { plan: "pro" });
  expect(await access()).toMatchObject({ plan: "pro", availableCredits: 80000, expiredCredits: 270000 });
  await admin("PATCH", "/apps/" + slug + "/licenses/" + manual.id, { plan: "trial" });
  expect(await access()).toMatchObject({ plan: "trial", availableCredits: 0, lockedCredits: 80000 });
  expect(await audit()).toMatchObject({ exceptions: [], ledger: 80000 });
});

it("việc chưa gửi trả toàn bộ dù chính sách giữ 100% khi bên cung cấp thu phí", async () => {
  await paid(320000);
  await publishCatalog(catalog(model({ refundPercent: 0 })));
  const q = await quote();
  const job = await submit(video, q);
  await publishCatalog({ ...catalog(), enabled: false });
  expect(await settleManagedJob(db, { jobId: job.id, outcome: "unsubmitted" })).toBe(true);
  expect(await access()).toMatchObject({ enabled: false, availableCredits: 320000, heldCredits: 0 });
  expect(await me("/ai/jobs/" + job.id)).toMatchObject({ status: "failed", chargedCredits: 0 });
});

it("chia nhiều ảnh và âm thanh quản lý dùng hai hạn mức độc lập", async () => {
  await license("trial");
  await publishTrial();
  const m = model({
    capability: "image.generate.v1",
    allowAudio: false,
    roles: [],
    maxReferences: 0,
    durationsMs: [],
    maxCount: 2,
    price: { ...model().price, unit: "image", manualCredits: 800 },
  });
  const audio = model({
    capability: "speech.generate.v1",
    allowAudio: false,
    roles: [],
    maxReferences: 0,
    durationsMs: [],
    price: { ...model().price, unit: "character", per: 1, manualCredits: 1 },
  });
  await publishCatalog({ ...catalog(), models: [m, audio] });
  const images = { capability: "image.generate.v1" as const, input: { prompt: "Hoa", count: 2 } };
  const one = await submit(images, await quote(images));
  expect(one.heldCredits).toBe(1600);
  const two = await submit(speech, await quote(speech));
  expect(two.heldCredits).toBe(4);
  await me("/ai/jobs", { request: speech, requestKey: crypto.randomUUID() }, 409);
  const state = await access();
  expect(state.quotas.find((q) => q.kind === "image")?.held).toBe(1);
  expect(state.quotas.find((q) => q.kind === "audio")?.held).toBe(1);
  expect(state.quotas.find((q) => q.kind === "video")?.held).toBe(0);
  expect(state.availableCredits).toBe(398396);
});

it("thay phiên bản giá và chọn rõ chất lượng, không tự chuyển mức khi thiếu tùy chọn", async () => {
  await paid(650000);
  const first = model();
  const high = model({ isDefault: false, quality: "High", price: { ...first.price, manualCredits: 350000 } });
  await publishCatalog({ ...catalog(), models: [first, high] });
  const withQuality = (quality: string) => ({
    capability: "video.generate.v1" as const,
    input: { prompt: "Sáng", durationMs: 5000, quality },
  });
  expect((await quote()).requiredCredits).toBe(320000);
  expect((await quote(withQuality("High"))).requiredCredits).toBe(350000);
  await me("/ai/quotes", { request: withQuality("Unknown") }, 422);
  const q = await quote();
  await publishCatalog(catalog({ ...high, isDefault: true }));
  await me("/ai/jobs", { request: video, quoteId: q.quoteId, requestKey: crypto.randomUUID() }, 409);
  expect((await quote()).requiredCredits).toBe(350000);
  await me("/ai/quotes", { request: withQuality("Standard") }, 422);
});

it("kỳ Trial theo UTC mới có định mức mới, trả lượt muộn không làm tăng quà tháng sau", async () => {
  await license("trial");
  await publishTrial();
  await publishCatalog();
  const userId = (await requireUserByEmail(db, email)).id;
  const job = await submit(video, await quote());
  await start(job);
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  await publishTrial({ ...trial, credits: 700000, limits: { ...trial.limits, video: 3 } });
  const original = await access();
  expect(original.availableCredits).toBe(80000);
  expect(original.quotas.find((q) => q.kind === "video")).toMatchObject({
    held: 1,
    limit: 1,
    resetsAt: next.toISOString(),
  });
  await db
    .update(creditLots)
    .set({ expiresAt: new Date(Date.now() - 1) })
    .where(and(eq(creditLots.accountId, accountId), eq(creditLots.source, "trial")));
  const newMonth = async () => (await readWallet(db, appId, userId, next)).access;
  expect(await newMonth()).toMatchObject({ availableCredits: 700000, heldCredits: 320000, expiredCredits: 80000 });
  await settleManagedJob(db, { jobId: job.id, outcome: "unbilled" });
  const after = await newMonth();
  expect(after).toMatchObject({ availableCredits: 700000, heldCredits: 0, expiredCredits: 400000 });
  expect(after.quotas.find((q) => q.kind === "video")).toMatchObject({ limit: 3, used: 0, held: 0 });
  expect((await audit()).exceptions).toEqual([]);
});

it("Trial và cấp tay cùng chi trả một job, chỉ trừ một lượt quà", async () => {
  await publishCatalog();
  await license("trial");
  await publishTrial({ ...trial, credits: 100000 });
  await admin("POST", "/apps/" + slug + "/credits/grants", {
    requestKey: crypto.randomUUID(),
    email,
    amount: 250000,
    note: reason,
  });
  const job = await submit(video, await quote());
  expect(await access()).toMatchObject({ heldCredits: 320000, periodCredits: 0, manualCredits: 30000 });
  await start(job);
  await settleManagedJob(db, { jobId: job.id, outcome: "success", resultKey: "private" });
  const after = await access();
  expect(after).toMatchObject({ availableCredits: 30000, heldCredits: 0, manualCredits: 30000 });
  expect(after.quotas.find((q) => q.kind === "video")).toMatchObject({ used: 1, held: 0 });
  expect((await audit()).exceptions).toEqual([]);
});

it("cấp tay cho Free dùng được ngay, giữ và trả về đúng lô, không cần mua Pro", async () => {
  await publishCatalog();
  await admin("POST", "/apps/" + slug + "/credits/grants", {
    requestKey: crypto.randomUUID(),
    email,
    amount: 320000,
    note: reason,
  });
  expect(await access()).toMatchObject({ plan: "free", enabled: true, availableCredits: 320000 });
  const job = await submit(video, await quote());
  expect(await access()).toMatchObject({ availableCredits: 0, heldCredits: 320000 });
  await me("/ai/quotes", { request: video }, 403);
  await start(job);
  await settleManagedJob(db, { jobId: job.id, outcome: "unbilled" });
  expect(await access()).toMatchObject({ availableCredits: 320000, heldCredits: 0 });
  expect((await audit()).exceptions).toEqual([]);
  await publishCatalog({ ...catalog(), audience: { mode: "selected", userIds: [] } });
  expect(await access()).toMatchObject({ enabled: false });
  await me("/ai/quotes", { request: video }, 503);
});

it("Trial dùng quà trước, hết lượt thì chỉ dùng phần cấp tay kể cả khi khóa Trial", async () => {
  await publishCatalog();
  await license("trial");
  await publishTrial();
  await admin("POST", "/apps/" + slug + "/credits/grants", {
    requestKey: crypto.randomUUID(),
    email,
    amount: 350000,
    note: reason,
  });
  expect(await access()).toMatchObject({ availableCredits: 750000 });
  const first = await submit(video, await quote());
  const q = await quote();
  expect(q.availableCredits).toBe(350000);
  const next = await submit(video, q);
  expect(await access()).toMatchObject({ periodCredits: 80000, manualCredits: 30000, heldCredits: 640000 });
  expect(await me("/ai/quotes", { request: video }, 402)).toMatchObject({ error: { availableCredits: 30000 } });
  for (const job of [next, first]) {
    await start(job);
    await settleManagedJob(db, { jobId: job.id, outcome: "unbilled" });
  }
  expect((await access()).quotas.find((q) => q.kind === "video")).toMatchObject({ used: 0, held: 0 });
  await publishTrial({ ...trial, enabled: false });
  expect(await access()).toMatchObject({ plan: "trial", manualCredits: 350000, availableCredits: 350000, enabled: true });
  expect((await quote()).availableCredits).toBe(350000);
  expect((await audit()).exceptions).toEqual([]);
});
