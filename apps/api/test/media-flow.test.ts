import { env, withEnv } from "cloudflare:workers";
import "../src/index.ts";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";
import { httpProvider } from "../src/ai/media-provider.ts";
import { simulated } from "../src/ai/simulated.ts";
import { createDb } from "../src/db/client.ts";
import { mediaSteps, providerCalls, studioAudit } from "../src/db/schema/index.ts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { createPublicApp } from "../src/routes/public/index.ts";
import { requireApp } from "../src/services/apps.ts";
import { verifyCallCost } from "../src/services/media-budget.ts";
import { mediaRuntime } from "../src/services/media-runtime.ts";
import { processMediaJob, sweepMediaJobs } from "../src/services/media-worker.ts";
import { admin, createTestApp, signIn } from "./helpers.ts";
import fixture from "./fixtures/media.json";
import samples from "./fixtures/media-samples.json";

const db = createDb(env.DB);
const adminApp = createAdminApp(async () => ({ email: "editor@example.com" }));
const publicApp = createPublicApp();

afterEach(() => vi.restoreAllMocks());

// Mỗi trường hợp dùng một ứng dụng, khóa ngẫu nhiên chỉ tồn tại trong test và
// một transport đọc mẫu cục bộ. Không dựa vào cấu hình nhà cung cấp của máy.
const cases = [
  ["image.generate.v1", [], "ok"],
  ["image.edit.v1", ["reference", "reference"], "ok"],
  ["video.generate.v1", [], "ok"],
  ["video.generate.v1", ["first"], "ok"],
  ["video.generate.v1", ["first", "last"], "ok"],
  ["video.generate.v1", ["reference", "video_reference"], "ok"],
  ["video.edit.v1", ["source"], "ok"],
  ["video.extend.v1", ["source"], "ok"],
  ["speech.generate.v1", [], "ok"],
  ["video.generate.v1", [], "vilao"],
  ["video.generate.v1", [], "ambiguous"],
  ["video.generate.v1", [], "recover"],
  ["image.generate.v1", [], "disableCatalog"],
  ["image.generate.v1", [], "disableModel"],
  ["image.generate.v1", [], "disableAccount"],
  ["image.generate.v1", [], "reenableAccount"],
  ["image.generate.v1", [], "restartSafety"],
  ["image.generate.v1", [], "disableBeforeCheck"],
  ["image.generate.v1", [], "rotateBeforeCheck"],
  ["image.generate.v1", [], "rotateCredential"],
  ["image.generate.v1", [], "changePriceBeforeCheck"],
  ["video.generate.v1", [], "refund"],
  ["video.generate.v1", [], "partial"],
  ["video.generate.v1", [], "freeFailure"],
] as const;
it.each(cases)(
  "P6-06 API → adapter HTTP → R2 → ví %s %j %s",
  async (capability, roles, resultType) => {
    const slug = await createTestApp();
    const appId = (await requireApp(db, slug)).id;
    const email = crypto.randomUUID() + "@example.com";
    const token = await signIn(email);
    const image = capability.startsWith("image.");
    const video = capability.startsWith("video.");
    const speech = capability === "speech.generate.v1";
    const viaVilao = resultType === "vilao" || resultType === "ambiguous";
    const durationMs = viaVilao ? 8000 : 5000;
    const provider = video && !viaVilao ? "runway" : "vilao";
    const model = image ? "gpt-image-2" : video ? (viaVilao ? "sora-2" : "happywan") : "tts-1";
    const reason = "Kiểm thử dữ liệu mô phỏng";
    const local = {
      ...env,
      AI_MASTER_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64(),
      AI_ALLOWED_MODELS: JSON.stringify([{ environment: env.ENVIRONMENT, appId, provider, model, capability }]),
    };
    vi.spyOn(local.AI_JOBS, "send").mockResolvedValue(undefined as never);
    const who = { Authorization: "Bearer " + token };

    async function request(method: string, path: string, body?: object, status = 200, staff = false) {
      const ctx = createExecutionContext();
      const base = staff ? "/api/apps/" + slug + "/ai" : "/v1/me/apps/" + slug + "/ai";
      const raw = body instanceof Uint8Array;
      const headers = {
        ...(!staff && who),
        "Content-Type": raw ? "application/octet-stream" : "application/json",
        ...(raw && { "Content-Length": String(body.length) }),
      };
      const response = (await withEnv(local, () =>
        (staff ? adminApp : publicApp).fetch(
          new Request(env.API_ORIGIN + base + path, {
            method,
            headers,
            body: raw ? body : JSON.stringify(body),
          }),
          local,
          ctx,
        ),
      )) as Response;
      await waitOnExecutionContext(ctx);
      expect(response.status, method + " " + path).toBe(status);
      return response;
    }
    const manage = (method: string, path: string, body: object, status = 200) =>
      request(method, path, body, status, true);
    await admin("POST", "/apps/" + slug + "/licenses", { email, plan: "pro", expiresAt: null }, 201);
    await admin("POST", "/apps/" + slug + "/credits/grants", {
      requestKey: crypto.randomUUID(),
      email,
      amount: 20000,
      note: reason,
    });
    const connection = await manage(
      "POST",
      "/connections",
      { provider, label: "Thử", reason, secret: crypto.randomUUID() },
      201,
    );
    const { id: providerAccountId } = await connection.json<{ id: string }>();
    const entry = {
      capability,
      model,
      providerAccountId,
      enabled: true,
      quality: "High",
      isDefault: true,
      evidence: reason,
      aspectRatios: image ? ["2:3"] : video ? ["16:9"] : [],
      resolutions: video ? ["720p"] : [],
      durationsMs: video ? [durationMs] : [],
      maxReferences: roles.length,
      roles: [...new Set<string>(roles)],
      maxCount: 1,
      allowAudio: false,
      refundPercent: resultType === "partial" || resultType === "freeFailure" ? 75 : null,
      price: { unit: "request", per: 1, costMicros: 10000, manualCredits: 20000, formula: null },
    };
    const settings = {
      scope: "catalog",
      value: {
        enabled: true,
        models: [entry],
        providerRefunds: [],
        formula: { method: "margin", basisPoints: 2000 },
        creditsPerUsd: 200000,
      },
    };
    const saved = await manage("PUT", "/settings/catalog", { revision: 0, settings, reason });
    const draft = await saved.json<{ revision: number; draft: { id: string } }>();
    await manage("POST", "/settings/catalog/publish", { revision: draft.revision, version: draft.draft.id, reason });
    const safety = {
      revision: 0,
      paused: false,
      reason,
      dailyMicros: 10000,
      maxConcurrent: 1,
      maxPerMinute: 5,
      unknownCostLimitMicros: null,
    };
    await manage("PUT", "/safety", safety);

    const assets = [];
    for (const role of roles) {
      const clip = role === "source" || role === "video_reference";
      const bytes = Uint8Array.fromBase64(clip ? samples.silent : samples.frame);
      const session = await request("POST", "/uploads", {
        fileName: clip ? "clip.mp4" : "image.jpg",
        mimeType: clip ? "video/mp4" : "image/jpeg",
        sizeBytes: bytes.length,
      });
      const { id } = await session.json<{ id: string }>();
      await request("PUT", "/uploads/" + id + "/parts/1", bytes);
      const result = await request("POST", "/uploads/" + id + "/complete");
      const { assetId } = await result.json<{ assetId: string }>();
      assets.push({ assetId, role });
    }
    const input = speech
      ? { text: "Xin chào", voice: "alloy" }
      : {
          prompt: "Mây trôi",
          assets,
          aspectRatio: image ? "2:3" : "16:9",
          ...(video && { durationMs, resolution: "720p" }),
        };
    const intent = { request: { capability, input }, requestKey: crypto.randomUUID() };
    const quote = await request("POST", "/quotes", intent);
    const { quoteId } = await quote.json<{ quoteId: string }>();
    const job = await request("POST", "/jobs", { ...intent, quoteId }, 202);
    const { id } = await job.json<{ id: string }>();
    const republish = async (value: typeof settings.value) => {
      const state = await manage("PUT", "/settings/catalog", { revision: 2, settings: { ...settings, value }, reason });
      const next = await state.json<{ revision: number; draft: { id: string } }>();
      await manage("POST", "/settings/catalog/publish", { revision: next.revision, version: next.draft.id, reason });
    };
    if (resultType === "changePriceBeforeCheck") {
      await republish({ ...settings.value, models: [{ ...entry, price: { ...entry.price, manualCredits: 50000 } }] });
    }
    if (
      resultType === "disableCatalog" ||
      resultType === "disableModel" ||
      resultType === "disableAccount" ||
      resultType === "reenableAccount" ||
      resultType === "restartSafety" ||
      resultType === "disableBeforeCheck" ||
      resultType === "rotateBeforeCheck" ||
      resultType === "rotateCredential"
    ) {
      const disableSelected = () =>
        republish({
          ...settings.value,
          models: [
            { ...entry, enabled: false },
            { ...entry, quality: "Low" },
          ],
        });
      if (resultType === "disableBeforeCheck") await disableSelected();
      if (resultType === "rotateBeforeCheck") {
        await manage("PATCH", "/connections/" + providerAccountId, { revision: 1, secret: crypto.randomUUID(), reason });
      }
      // Ngoại trừ trường hợp trên, đổi cấu hình sau khi core đã đồng ý nhưng trước batch submitting.
      let switched = false;
      const runtime: typeof mediaRuntime = {
        ...mediaRuntime,
        async canSubmit(...args) {
          const enabled = await mediaRuntime.canSubmit(...args);
          if (resultType === "rotateBeforeCheck" || resultType === "disableBeforeCheck") return enabled;
          if (!enabled) return false;
          if (resultType === "disableCatalog") await republish({ ...settings.value, enabled: false });
          else if (resultType === "disableModel") await disableSelected();
          else if (resultType === "restartSafety") {
            await manage("PUT", "/safety", { ...safety, revision: 1, paused: true });
            await manage("PUT", "/safety", { ...safety, revision: 2, paused: false });
          } else {
            const update = resultType === "rotateCredential" ? { secret: crypto.randomUUID() } : { enabled: false };
            await manage("PATCH", "/connections/" + providerAccountId, { revision: 1, reason, ...update });
            if (resultType === "reenableAccount") {
              await manage("PATCH", "/connections/" + providerAccountId, { revision: 2, reason, enabled: true });
            }
          }
          switched = true;
          return enabled;
        },
      };
      const transport = vi.fn<typeof fetch>(async () => Response.json({ data: [{ b64_json: samples.portrait }] }));
      const process = () =>
        processMediaJob(local, db, id, { runtime, provider: (_, context) => httpProvider(context, transport) });
      await process();
      await process();
      expect(switched).toBe(resultType !== "disableBeforeCheck" && resultType !== "rotateBeforeCheck");
      expect(transport.mock.calls.length).toBe(0);
      expect(await (await request("GET", "/jobs/" + id)).json()).toMatchObject({ status: "failed", chargedCredits: 0 });
      expect(await db.select().from(providerCalls).where(eq(providerCalls.jobId, id)).get()).toMatchObject({
        submittedAt: null,
        source: "unsubmitted",
        actualMicros: 0,
        externalId: null,
      });
      expect((await (await manage("POST", "/wallets/audit", {})).json<{ exceptions: unknown[] }>()).exceptions).toEqual(
        [],
      );
      return;
    }
    const complete = {
      id: "fixture",
      status: "SUCCEEDED",
      cost: { credits: 0.88 },
      output: ["https://dnznrvs05pmza.cloudfront.net/clip.mp4"],
    };
    const success =
      resultType === "recover" ||
      resultType === "ok" ||
      resultType === "vilao" ||
      resultType === "changePriceBeforeCheck";
    const responses =
      resultType === "ambiguous"
        ? [new Response(null, { status: 503, headers: { "x-request-id": "pending-proof" } })]
        : viaVilao
          ? [
              ...fixture.video.map((row) => Response.json(row)),
              new Response(Uint8Array.fromBase64(samples.vilao), { headers: { "Content-Type": "video/mp4" } }),
            ]
          : !success
            ? [
                Response.json({ id: "fixture" }),
                Response.json({
                  id: "fixture",
                  status: "FAILED",
                  cost: { credits: resultType === "freeFailure" ? 0 : 0.88 },
                }),
              ]
            : video
              ? [
                  Response.json({ id: "fixture" }),
                  Response.json(complete),
                  Response.json(complete),
                  new Response(Uint8Array.fromBase64(samples.silent), { headers: { "Content-Type": "video/mp4" } }),
                ]
              : image
                ? [Response.json({ data: [{ b64_json: samples.portrait }] })]
                : [
                    new Response(
                      (
                        await simulated.generate(
                          { capability: "speech.generate.v1", input: { text: "Thử", voice: "alloy" } },
                          AbortSignal.timeout(1000),
                        )
                      ).body,
                      { headers: { "Content-Type": "audio/wav" } },
                    ),
                  ];
    const transport = vi.fn<typeof fetch>(async () => {
      const response = responses.shift();
      if (!response) throw new Error("Lần gọi ngoài dự kiến");
      return response;
    });
    const process = () =>
      processMediaJob(local, db, id, {
        runtime: mediaRuntime,
        provider: (_, context) => httpProvider(context, transport),
      });
    await process();
    if (video) {
      await manage("PATCH", "/connections/" + providerAccountId, { revision: 1, secret: crypto.randomUUID(), reason });
      await manage("PUT", "/safety", { ...safety, revision: 1, paused: true });
      if (resultType === "recover") {
        await republish({ ...settings.value, enabled: false });
        const path = "/jobs/" + id + "/recheck";
        await db
          .update(mediaSteps)
          .set({ nextAt: new Date(0), deadline: new Date(0) })
          .where(eq(mediaSteps.jobId, id));
        await process();
        expect(await (await request("GET", "/jobs/" + id)).json()).toMatchObject({ status: "needs_review" });
        await manage("POST", path, { reason });
        await manage("POST", path, { reason }, 409);
        responses.unshift(Response.json({ id: "fixture", status: "RUNNING" }));
        await process();
        expect(await (await request("GET", "/jobs/" + id)).json()).toMatchObject({
          status: "needs_review",
          chargedCredits: null,
        });
        await manage("POST", path, { reason });
        expect(await db.select().from(studioAudit).where(eq(studioAudit.subject, id))).toMatchObject([
          { action: "job.recheck", reason },
          { action: "job.recheck", reason },
        ]);
      }
      for (let i = 0; i < (resultType === "vilao" ? 2 : 1); ++i) {
        await db
          .update(mediaSteps)
          .set({ nextAt: new Date(0) })
          .where(eq(mediaSteps.jobId, id));
        await process();
      }
      if (resultType === "ambiguous") {
        await manage("POST", "/jobs/" + id + "/recheck", { reason }, 409);
        const status = await request("GET", "/jobs/" + id);
        expect(await status.json()).toMatchObject({ status: "needs_review", chargedCredits: null });
        const call = await db.select().from(providerCalls).where(eq(providerCalls.jobId, id)).get();
        expect(call?.closedAt).toBeNull();
        expect(
          await verifyCallCost(db, {
            appId,
            providerAccountId,
            callId: call!.id,
            externalId: "pending-proof",
            micros: 0,
            source: "review",
          }),
        ).toBe(true);
        const path = "/jobs/" + id + "/resolve";
        const resolution = { outcome: "unbilled", reason: "Có xác nhận miễn phí" };
        await manage("POST", path, resolution);
        await manage("POST", path, resolution, 422);
        await sweepMediaJobs(local, db);
        await process();
      }
      if (resultType === "vilao") {
        expect(transport.mock.calls.slice(1).map(([url]) => url)).toEqual([
          "https://api.vilao.ai/v1/videos/video_fixture?model=sora-2",
          "https://api.vilao.ai/v1/videos/video_fixture?model=sora-2",
          "https://api.vilao.ai/v1/videos/video_fixture/content?model=sora-2",
        ]);
      }
    }
    const result = await (await request("GET", "/jobs/" + id)).json<{ status: string; chargedCredits: number }>();
    expect(result).toMatchObject({
      status: success ? "succeeded" : "failed",
      chargedCredits: success ? 20000 : resultType === "partial" ? 5000 : 0,
    });
    if (resultType === "recover") {
      await manage("POST", "/jobs/" + id + "/recheck", { reason }, 409);
      const jobs = await request("GET", "/jobs", undefined, 200, true);
      expect(await jobs.json()).toMatchObject([{ id, status: "succeeded", resultUrl: null, canRecheck: false }]);
    }
    const file = await request("GET", "/jobs/" + id + "/result", undefined, success ? 200 : 404);
    if (success) expect(file.headers.get("cache-control")).toContain("no-store");
    const calls = await db.select().from(providerCalls).where(eq(providerCalls.jobId, id));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      estimatedMicros: 10000,
      actualMicros: resultType === "freeFailure" || resultType === "ambiguous" ? 0 : provider === "runway" ? 8800 : null,
    });
    expect(calls[0]!.closedAt).toBeTruthy();
    expect(transport.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    expect(responses).toHaveLength(0);
    const audit = await manage("POST", "/wallets/audit", {});
    expect((await audit.json<{ exceptions: unknown[] }>()).exceptions).toEqual([]);
  },
);
