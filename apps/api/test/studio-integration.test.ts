import {
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env, withEnv } from "cloudflare:workers";
import type { AiAccess, AiJob, AiQuote, StudioVersion } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { creditEntries, creditLots, mediaSteps, providerCalls, studioAudit } from "../src/db/schema/index.ts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { buy, db, envelope, newBuyer, openWorkerShop, replay, sign } from "./billing-helpers.ts";
import { proOrder, type Recorded, subscription } from "./fixtures/polar-events.ts";
import { admin, createTestApp } from "./helpers.ts";
import samples from "./fixtures/media-samples.json";

afterEach(() => vi.restoreAllMocks());

const reason = "Thử toàn tuyến trên máy cục bộ";
const capability = "image.generate.v1";
const provider = "vilao";
const model = "gpt-image-2";
const request = { capability, input: { prompt: "Bầu trời sáng", aspectRatio: "2:3" } };
const safety = {
  revision: 0,
  paused: false,
  reason,
  dailyMicros: 100_000,
  maxConcurrent: 1,
  maxPerMinute: 5,
  unknownCostLimitMicros: null,
};

async function setup() {
  const shop = await openWorkerShop();
  const trial = await newBuyer();
  const { appId, slug, token } = shop;
  const actor = "editor@example.org";
  const adminApp = createAdminApp(async () => ({ email: actor }));
  const grants = (...roles: string[]) => JSON.stringify({ [actor]: { [appId]: roles } });
  const bindings: Env = {
    ...env,
    AI_ADMIN_GRANTS: grants("secrets", "edit", "view", "publish", "review"),
    AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64(),
    AI_ALLOWED_MODELS: JSON.stringify([{ environment: env.ENVIRONMENT, appId, provider, model, capability }]),
  };
  const enqueue = vi.spyOn(bindings.AI_JOBS, "send").mockResolvedValue(undefined as never);
  const root = "/v1/me/apps/" + slug;
  const base = "/api/apps/" + slug;
  const credential = crypto.randomUUID();

  async function fetchRoute(
    path: string,
    method: string,
    headers: Record<string, string>,
    body?: string,
    local = bindings,
  ) {
    const ctx = createExecutionContext();
    const req = new Request<unknown, IncomingRequestCfProperties>(new URL(path, local.API_ORIGIN), {
      method,
      body,
      headers: { "Content-Type": "application/json", ...headers },
    });
    const response = await withEnv(local, () =>
      path.startsWith(base) ? adminApp.fetch(req, local, ctx) : worker.fetch(req, local, ctx),
    );
    await waitOnExecutionContext(ctx);
    if (!(response instanceof Response)) throw new Error("Worker không trả phản hồi");
    return response;
  }

  async function manage(
    path: string,
    method: string,
    body?: object,
    status = 200,
    permissions = bindings.AI_ADMIN_GRANTS,
  ) {
    const result = await fetchRoute(base + path, method, {}, JSON.stringify(body), {
      ...bindings,
      AI_ADMIN_GRANTS: permissions,
    });
    expect(result.status, method + " " + path).toBe(status);
    return result;
  }

  async function client<T>(path: string, input?: object, status = 200, bearer = token): Promise<T> {
    const result = await fetchRoute(
      root + "/ai" + path,
      input ? "POST" : "GET",
      { Authorization: "Bearer " + bearer },
      JSON.stringify(input),
    );
    expect(result.status, path).toBe(status);
    const value = await result.text();
    expect(value.includes(credential)).toBe(false);
    return JSON.parse(value) as T;
  }

  async function webhook(event: Recorded, id?: string) {
    const body = envelope(event);
    const response = await fetchRoute("/v1/webhooks/polar", "POST", await sign(body, { id }), body);
    expect(response.status).toBe(202);
  }

  async function configure(scope: string, value: object) {
    const path = "/ai/settings/" + scope;
    const saved = await manage(path, "PUT", { revision: 0, settings: { scope, value }, reason });
    const { revision, draft } = await saved.json<{ revision: number; draft: StudioVersion }>();
    await manage(path + "/publish", "POST", { revision, version: draft.id, reason });
  }
  const connection = await manage(
    "/ai/connections",
    "POST",
    { label: "Kiểm thử", provider, reason, secret: credential },
    201,
  );
  const { id: providerAccountId } = await connection.json<{ id: string }>();
  await configure("catalog", {
    enabled: true,
    creditsPerUsd: 200_000,
    formula: { method: "margin", basisPoints: 2000 },
    providerRefunds: [],
    models: [
      {
        capability,
        model,
        providerAccountId,
        enabled: true,
        isDefault: true,
        quality: "High",
        evidence: reason,
        aspectRatios: ["2:3"],
        resolutions: [],
        durationsMs: [],
        maxReferences: 0,
        roles: [],
        maxCount: 1,
        allowAudio: false,
        refundPercent: 75,
        price: { unit: "request", per: 1, costMicros: 10_000, manualCredits: 20_000, formula: null },
      },
    ],
  });
  const buyPro = replay(shop, await buy(shop, "pro"));
  await webhook(buyPro(subscription[0]));
  expect((await client<AiAccess>("/access")).plan).toBe("free");
  // Giữ nguyên cấu trúc sự kiện đã ẩn danh và dịch kỳ vào khoảng thời gian của D1 local.
  const now = Date.now();
  const event = buyPro(proOrder[1], {
    items: [
      {
        amount: 999,
        proration: false,
        start_timestamp: new Date(now - 60_000).toISOString(),
        end_timestamp: new Date(now + 86_400_000).toISOString(),
      },
    ],
  });
  const eventId = "msg_" + crypto.randomUUID();
  await webhook(event, eventId);
  await webhook(event, eventId);
  const access = (bearer = token) => client<AiAccess>("/access", undefined, 200, bearer);
  expect(await access()).toMatchObject({ plan: "pro", enabled: true, availableCredits: 2_800_000 });

  const queue = (jobId: string, local: Env = bindings) =>
    worker.queue(
      createMessageBatch(
        "app-hub-ai-jobs",
        [1, 2].map((attempts) => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts, body: { jobId } })),
      ),
      local,
    );
  return {
    shop,
    trial,
    enqueue,
    manage,
    client,
    credential,
    webhook,
    event,
    access,
    configure,
    fetchRoute,
    queue,
    grants,
    bindings,
  };
}

it("đơn Pro ký thật → giữ tiền → Queue → HTTP mô phỏng → tệp riêng và một lần quyết toán, tách biệt Trial", async () => {
  const {
    shop,
    trial,
    enqueue,
    manage,
    client,
    credential,
    webhook,
    event,
    access,
    configure,
    fetchRoute,
    queue,
    grants,
  } = await setup();
  const requestKey = crypto.randomUUID();
  const intent = { requestKey, request };
  const providerHttp = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    expect(req.url).toBe("https://api.vilao.ai/v1/images/generations");
    expect(req.method).toBe("POST");
    expect(req.headers.get("Authorization") === "Bearer " + credential).toBe(true);
    expect(await req.json()).toMatchObject({ model, prompt: request.input.prompt });
    return Response.json({ data: [{ b64_json: samples.portrait }] });
  });
  const { quoteId, requiredCredits } = await client<AiQuote>("/quotes", intent);
  expect(requiredCredits).toBe(20_000);
  const job = { ...intent, quoteId };
  expect(await (await manage("/ai/safety", "GET")).json()).toMatchObject({ paused: true, dailyMicros: 0 });
  await manage("/ai/safety", "PUT", safety, 403, grants("view"));
  await client("/jobs", job, 503);
  expect(enqueue).not.toHaveBeenCalled();
  expect(await access()).toMatchObject({ availableCredits: 2_800_000, heldCredits: 0 });
  await manage("/ai/safety", "PUT", safety);
  const { id } = await client<AiJob>("/jobs", job, 202);
  expect(await client("/jobs", job, 202)).toMatchObject({ id });
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect(await access()).toMatchObject({ availableCredits: 2_780_000, heldCredits: 20_000 });
  await queue(id);
  await webhook(event);
  const done = await client<AiJob>("/jobs?requestKey=" + requestKey);
  expect(done).toMatchObject({
    id,
    status: "succeeded",
    chargedCredits: 20_000,
    outputs: [{ index: 0, mimeType: "image/png" }],
  });
  const path = "/ai/users/" + shop.user.id + "/entries?limit=1";
  await manage(path, "GET", undefined, 403, grants("review"));
  const first = await (await manage(path, "GET")).json<{ next: string; items: { id: string }[] }>();
  expect(first.items).toMatchObject([
    {
      kind: "settle",
      jobId: id,
      allocations: [{ source: "pro", held: 20000, charged: 20000, lot: { amount: 2800000, spent: 20000 } }],
    },
  ]);
  expect(first.next).toBe(first.items[0]?.id);
  const other = await createTestApp();
  expect(await admin("GET", "/apps/" + other + path)).toEqual({ items: [], next: null });
  await admin("POST", "/apps/" + other + "/ai/jobs/" + id + "/recheck", { reason }, 404);
  const wrongGrant = JSON.stringify({ "editor@example.org": { [crypto.randomUUID()]: ["view"] } });
  await manage(path, "GET", undefined, 403, wrongGrant);
  await manage("/billing/overview", "GET", undefined, 403, wrongGrant);
  const personal = await fetchRoute("/v1/me/apps/" + shop.slug + "/credits/entries", "GET", {
    Authorization: "Bearer " + shop.token,
  });
  expect(personal.status).toBe(200);
  expect(await personal.text()).not.toContain('"lot":');
  expect(await (await manage(path + "&before=" + first.next, "GET")).json()).toMatchObject({
    items: [{ kind: "hold", jobId: id }],
  });
  expect(await (await manage("/ai/users/" + trial.user.id + "/entries?before=" + first.next, "GET")).json()).toEqual({
    items: [],
    next: null,
  });
  const url = done.outputs![0]!.resultUrl;
  expect(new URL(url, env.API_ORIGIN).origin).toBe(env.API_ORIGIN);
  const download = (bearer?: string) => fetchRoute(url, "GET", bearer ? { Authorization: "Bearer " + bearer } : {});
  expect((await download()).status).toBe(401);
  expect((await download(trial.token)).status).toBe(404);
  const result = await download(shop.token);
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toContain("no-store");
  expect(new Uint8Array(await result.arrayBuffer()).toBase64()).toBe(samples.portrait);
  await manage("/ai/safety", "PUT", { ...safety, revision: 1, paused: true });
  expect(await client("/jobs", job, 202)).toMatchObject({ id, status: "succeeded" });
  await queue(id);
  expect(providerHttp).toHaveBeenCalledTimes(1);
  const wallet = await readWallet(db, shop.appId, shop.user.id);
  expect(wallet.access).toMatchObject({ availableCredits: 2_780_000, heldCredits: 0, quotas: [] });
  const ledger = await db.select().from(creditEntries).where(eq(creditEntries.accountId, wallet.account.id));
  expect(ledger.map((entry) => entry.kind).sort()).toEqual(["grant", "hold", "settle"]);
  expect(ledger.reduce((total, entry) => total + entry.amount, 0)).toBe(2_780_000);
  expect(await db.select().from(creditLots).where(eq(creditLots.accountId, wallet.account.id))).toMatchObject([
    { source: "pro", spent: 20_000, held: 0, remaining: 2_780_000 },
  ]);

  await manage("/licenses", "POST", { email: trial.user.email, plan: "trial", expiresAt: null }, 201);
  await client("/quotes", intent, 403, trial.token);
  await configure("trial", { enabled: true, credits: 400_000, limits: { image: 1, video: 0, audio: 0 } });
  await manage("/ai/safety", "PUT", { ...safety, revision: 2 });
  const trialQuote = await client<AiQuote>("/quotes", intent, 200, trial.token);
  const trialJob = await client<AiJob>("/jobs", { ...intent, quoteId: trialQuote.quoteId }, 202, trial.token);
  expect(trialJob.id).not.toBe(id);
  await queue(trialJob.id);
  const trialAccess = await access(trial.token);
  expect(trialAccess).toMatchObject({ plan: "trial", availableCredits: 380_000, heldCredits: 0 });
  expect(trialAccess.quotas.find((q) => q.kind === "image")).toMatchObject({ used: 1, held: 0 });
  await client("/quotes", { request, requestKey: crypto.randomUUID() }, 429, trial.token);
  expect(providerHttp).toHaveBeenCalledTimes(2);
  expect(await access()).toMatchObject({ availableCredits: 2_780_000, quotas: [] });
});

it("mất phản hồi giữ nguyên khoản chờ cho người được phân quyền xử lý, quét định kỳ đóng đúng cuộc gọi", async () => {
  const { shop, enqueue, manage, client, access, queue, grants, bindings } = await setup();
  await manage("/ai/safety", "PUT", safety);
  const intent = { requestKey: crypto.randomUUID(), request };
  const { quoteId } = await client<AiQuote>("/quotes", intent);
  const { id } = await client<AiJob>("/jobs", { ...intent, quoteId }, 202);
  const providerHttp = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  await queue(id);
  expect(await client("/jobs/" + id)).toMatchObject({ status: "needs_review", chargedCredits: null });
  expect((await access()).heldCredits).toBe(20_000);
  const review = "/ai/jobs/" + id + "/resolve";
  const decision = { outcome: "billed_failure", reason: "Đã xác nhận phí" };
  await manage("/ai/jobs/" + id + "/recheck", "POST", { reason }, 403, grants("view"));
  await manage("/ai/jobs/" + id + "/recheck", "POST", { reason }, 422);
  await manage(review, "POST", decision, 403, grants("view"));
  await manage(review, "POST", { outcome: "refund" }, 422);
  await manage(review, "POST", decision);
  await manage(review, "POST", decision, 422);
  expect(await client("/jobs/" + id)).toMatchObject({ status: "failed", chargedCredits: 5_000 });
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController(), { ...bindings, POLAR_ENABLED: "0" }, ctx);
  await waitOnExecutionContext(ctx);
  await queue(id);
  expect(enqueue).toHaveBeenCalledTimes(1);
  expect(providerHttp).toHaveBeenCalledTimes(1);
  expect(await access()).toMatchObject({ heldCredits: 0, availableCredits: 2_795_000 });
  const calls = await db.select().from(providerCalls).where(eq(providerCalls.appId, shop.appId));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.closedAt).toBeTruthy();
  expect((await db.select().from(mediaSteps).where(eq(mediaSteps.jobId, id)).get())?.phase).toBe("done");
  expect(await db.select().from(studioAudit).where(eq(studioAudit.subject, id))).toMatchObject([
    { action: "job.resolve.billed_failure", reason: decision.reason },
  ]);
});

it("rút quyền model trước gửi khóa tải lên và trả đủ khoản giữ, kể cả khi Queue giao lại", async () => {
  const { shop, bindings, client, access, fetchRoute, manage, queue } = await setup();
  await manage("/ai/safety", "PUT", safety);
  const intent = { requestKey: crypto.randomUUID(), request };
  const { quoteId } = await client<AiQuote>("/quotes", intent);
  const { id } = await client<AiJob>("/jobs", { ...intent, quoteId }, 202);
  const local = { ...bindings, AI_ALLOWED_MODELS: "[]" };
  const http = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Không được gửi ra ngoài"));
  const url = "/v1/me/apps/" + shop.slug + "/ai";
  const who = { Authorization: "Bearer " + shop.token };
  const upload = JSON.stringify({ fileName: "test.png", mimeType: "image/png", sizeBytes: 1024 });
  expect((await fetchRoute(url + "/uploads", "POST", {}, upload, local)).status).toBe(401);
  expect((await fetchRoute(url + "/uploads", "POST", who, upload, local)).status).toBe(503);
  expect(await (await fetchRoute(url + "/catalog", "GET", who, undefined, local)).json()).toEqual({ items: [] });
  await queue(id, local);
  await queue(id);
  expect(http).not.toHaveBeenCalled();
  expect(await client("/jobs/" + id)).toMatchObject({ status: "failed", chargedCredits: 0, refundedCredits: 20_000 });
  expect(await access()).toMatchObject({ availableCredits: 2_800_000, heldCredits: 0 });
  expect(await db.select().from(providerCalls).where(eq(providerCalls.jobId, id))).toMatchObject([
    { submittedAt: null, actualMicros: 0, source: "unsubmitted" },
  ]);
});

it("hai quản trị viên cùng lưu giới hạn chỉ ghi một bản, phân quyền theo ứng dụng", async () => {
  const { shop, manage, grants, fetchRoute, bindings } = await setup();
  await manage("/billing/overview", "GET", undefined, 403, grants("review"));
  await manage("/billing/overview", "GET", undefined, 200, grants("view"));
  await manage("/billing/events", "GET", undefined, 403, grants("view"));
  await manage("/billing/events", "GET", undefined, 200, grants("review"));
  const path = "/api/apps/" + shop.slug + "/ai/safety";
  const writes = await Promise.all(
    ["a", "b"].map((name) => {
      const email = name + "@example.test";
      const app = createAdminApp(async () => ({ email }));
      const local = { ...bindings, AI_ADMIN_GRANTS: JSON.stringify({ [email]: { [shop.appId]: ["publish"] } }) };
      return app.request(
        path,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...safety, reason: name + reason }),
        },
        local,
      );
    }),
  );
  expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await (await fetchRoute(path, "GET", {})).json()).toMatchObject({ revision: 1 });
  await manage("/ai/safety", "PUT", safety, 409);
  await manage("/ai/safety", "PUT", { ...safety, revision: 1, paused: true });
  expect(await (await manage("/ai/safety", "GET")).json()).toMatchObject({ revision: 2, paused: true });
});
