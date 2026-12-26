/// <reference types="vite/client" />
import { createMessageBatch } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { afterEach, expect, it, vi } from "vitest";
import { createDb, type Db } from "../src/db/client.ts";
import { aiJobs, creditEntries, providerCalls } from "../src/db/schema/index.ts";
import worker from "../src/index.ts";
import { requireApp } from "../src/services/apps.ts";
import { ensureAccount } from "../src/services/credits.ts";
import { requireUserByEmail } from "../src/services/licenses.ts";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";
import { publishFixture, publish } from "./media-catalog.ts";
import fixture from "./fixtures/media.json";

type Grants = {
  paidGrantStatements(
    db: Db,
    input: {
      accountId: string;
      orderKey: string;
      amount: number;
      valueCents: number;
      offerVersion: string;
      kind: "pro";
      period: { subscriptionKey: string; startsAt: Date; endsAt: Date };
    },
  ): readonly [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]];
};
// Phụ thuộc chỉ có trên nhánh core. Khi có bảng snapshot, đây là kiểm tra bắt buộc.
const grants = import.meta.glob<Grants>("../src/services/paid-credits.ts", { eager: true });
const integrated = it.runIf("snapshot" in aiJobs);
const db = createDb(env.DB);
afterEach(() => vi.restoreAllMocks());

async function context(speech = false) {
  const enqueue = vi.spyOn(env.AI_JOBS, "send").mockResolvedValue(undefined as never);
  const slug = await createTestApp();
  const email = crypto.randomUUID() + "@example.com";
  const token = await signIn(email);
  const user = await requireUserByEmail(db, email);
  const { id: appId } = await requireApp(db, slug);
  const { id: accountId } = await ensureAccount(db, appId, user.id);
  await publishFixture(slug, speech);
  await admin("PUT", "/apps/" + slug + "/ai/safety", {
    paused: false,
    dailyMicros: 120000,
    unknownCostLimitMicros: null,
    maxPerMinute: 5,
    maxConcurrent: 3,
    reason: "Kiểm thử tích hợp",
  });
  const base = "/v1/me/apps/" + slug;
  const headers = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  const me = (path: string, data?: unknown) =>
    publicFetch(base + path, {
      headers,
      ...(data !== undefined && { method: "POST", body: JSON.stringify(data) }),
    });
  return { slug, email, accountId, appId, headers, me, enqueue };
}

async function run(jobId: string) {
  await worker.queue(
    createMessageBatch(
      "app-hub-ai-jobs",
      [1, 2].map((n) => ({
        id: String(n),
        timestamp: new Date(),
        attempts: n,
        body: { jobId },
      })),
    ),
    env,
  );
}

integrated("P5-09 API báo giá, lô Pro, gửi lại, Queue trùng, sổ và tải tệp riêng", async () => {
  const { appId, accountId, me, headers, enqueue } = await context();
  const { requestKey, request } = fixture;
  expect((await me("/ai/quotes", { request, requestKey })).status).toBe(403);
  const grant = Object.values(grants)[0]!;
  await db.batch(
    grant.paidGrantStatements(db, {
      accountId,
      orderKey: crypto.randomUUID(),
      amount: 320000,
      valueCents: 999,
      offerVersion: "test",
      kind: "pro",
      period: {
        subscriptionKey: crypto.randomUUID(),
        startsAt: new Date(Date.now() - 5000),
        endsAt: new Date(Date.now() + 3600000),
      },
    }),
  );
  const quote = await me("/ai/quotes", { request, requestKey });
  expect(quote.status).toBe(200);
  const { quoteId } = await quote.json<{ quoteId: string }>();
  const body = { request, requestKey, quoteId };
  const first = await me("/ai/jobs", body);
  expect(first.status).toBe(202);
  const { id } = await first.json<{ id: string }>();
  expect(await (await me("/ai/jobs", body)).json()).toMatchObject({ id });
  expect((await me("/ai/quotes", { request, requestKey: crypto.randomUUID() })).status).toBe(402);
  expect(enqueue).toHaveBeenCalledTimes(1);
  await run(id);
  const done = await (await me("/ai/jobs?requestKey=" + requestKey)).json<{ resultUrl: string }>();
  expect(done).toMatchObject({
    id,
    status: "succeeded",
    chargedCredits: 320000,
    outputs: [{ index: 0, mimeType: "image/png" }],
  });
  const file = await publicFetch(done.resultUrl, { headers });
  expect(file.status).toBe(200);
  expect(new Uint8Array(await file.arrayBuffer()).toBase64()).toBe(fixture.data[0]!.b64_json);
  expect((await publicFetch(done.resultUrl)).status).toBe(401);
  const calls = await db.select().from(providerCalls).where(eq(providerCalls.appId, appId));
  expect(calls).toHaveLength(1);
  expect(calls[0]?.submittedAt).toBeTruthy();
  const entries = await db.select().from(creditEntries).where(eq(creditEntries.accountId, accountId));
  expect(entries.filter((e) => e.kind === "settle")).toHaveLength(1);
  expect(entries.reduce((balance, e) => balance + e.amount, 0)).toBe(0);
});

integrated("P6-05 giọng nói Emotion, giữ đúng một lượt Trial rồi quyết toán", async () => {
  const { slug, email, me, appId } = await context(true);
  await admin("POST", "/apps/" + slug + "/licenses", { email, plan: "trial", expiresAt: null }, 201);
  await publish(slug, {
    scope: "trial",
    value: {
      enabled: true,
      credits: 400000,
      limits: { image: 0, audio: 1, video: 0 },
    },
  });
  const request = { capability: "speech.generate.v1", input: { text: "Xin chào", voice: "alloy" } };
  const requestKey = crypto.randomUUID();
  const { quoteId } = await (await me("/ai/quotes", { requestKey, request })).json<{ quoteId: string }>();
  const { id } = await (await me("/ai/jobs", { quoteId, requestKey, request })).json<{ id: string }>();
  const access = async () =>
    (await me("/ai/access")).json<{ quotas: { kind: string; used: number; held: number }[] }>();
  expect((await access()).quotas.find((q) => q.kind === "audio")).toMatchObject({ used: 0, held: 1 });
  await run(id);
  expect((await access()).quotas.find((q) => q.kind === "audio")).toMatchObject({ used: 1, held: 0 });
  expect(await db.select().from(providerCalls).where(eq(providerCalls.appId, appId))).toHaveLength(1);
});
