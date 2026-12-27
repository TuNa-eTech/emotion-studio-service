import { env } from "cloudflare:workers";
import { type AiRequest, mappingKey, type StudioModel, isVisual, StudioProvider } from "@app-hub/contracts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { vi } from "vitest";
import type { MediaRequest } from "../src/ai/media-options.ts";
import { type MediaProvider, type Receipt } from "../src/ai/media-provider.ts";
import { createDb, type Db } from "../src/db/client.ts";
import {
  aiJobs,
  creditAccounts,
  creditEntries,
  mediaSteps,
  modelApprovals,
  providerAccounts,
  providerCalls,
  studioVersions,
} from "../src/db/schema/index.ts";
import { requireApp } from "../src/services/apps.ts";
import { ensureAccount } from "../src/services/credits.ts";
import { requireUserByEmail } from "../src/services/licenses.ts";
import { reserveMediaStatements, validateMediaAssets } from "../src/services/media.ts";
import type { Reservation } from "../src/services/media-budget.ts";
import { mediaRuntime, type MediaSettlement, type MediaRuntime } from "../src/services/media-runtime.ts";
import type { mediaProvider } from "../src/ai/media-registry.ts";
import { admin, createTestApp, signIn } from "./helpers.ts";
import fixture from "./fixtures/media.json";
import samples from "./fixtures/media-samples.json";

export const db = createDb(env.DB);
export const picture = () => ({
  mimeType: "image/png",
  body: new Blob([Uint8Array.fromBase64(fixture.data[0]!.b64_json)]).stream(),
});
export const movie = () => ({
  mimeType: "video/mp4",
  body: new Blob([Uint8Array.fromBase64(samples.silent)]).stream(),
});
export const video = {
  capability: "video.generate.v1",
  input: { prompt: "Gió", durationMs: 5000, aspectRatio: "16:9" },
};
export const wait = { status: "waiting", externalId: "remote-video" } as const;

export const job = (id: string) => db.select().from(aiJobs).where(eq(aiJobs.id, id)).get();
export const step = (id: string) => db.select().from(mediaSteps).where(eq(mediaSteps.jobId, id)).get();
export const call = (id: string) => db.select().from(providerCalls).where(eq(providerCalls.jobId, id)).get();
export const due = (id: string) =>
  db
    .update(mediaSteps)
    .set({ nextAt: new Date(0) })
    .where(eq(mediaSteps.jobId, id));
export const policy = {
  paused: false,
  dailyMicros: 1_000_000,
  maxConcurrent: 10,
  maxPerMinute: 20,
  unknownCostLimitMicros: null as number | null,
  reason: "Bộ kiểm thử",
};

export async function setup() {
  const slug = await createTestApp();
  const email = crypto.randomUUID() + "@example.com";
  const token = await signIn(email);
  const owner = { appId: (await requireApp(db, slug)).id, userId: (await requireUserByEmail(db, email)).id };
  await admin("POST", `/apps/${slug}/licenses`, { email, plan: "pro", expiresAt: null }, 201);
  await admin("POST", `/apps/${slug}/credits/grants`, {
    requestKey: crypto.randomUUID(),
    email,
    amount: 2_000_000,
    note: "Thử",
  });
  const { id: accountId } = await ensureAccount(db, owner.appId, owner.userId);
  let revision = 0;
  const safety = (changes: Partial<typeof policy> = {}) =>
    admin("PUT", `/apps/${slug}/ai/safety`, { ...policy, ...changes, revision: revision++ });
  await safety();

  // Mô phỏng hai cổng của core bằng cùng giao dịch D1. Không cấp quyền hay
  // cài đặt nhà cung cấp trong mã chạy thật. Sổ thử chỉ có một nguồn.
  const providerAccountId = crypto.randomUUID();
  const cost = 320_000;
  const catalog: StudioModel[] = [];
  const credentialVersion = crypto.randomUUID();
  async function admit(
    request: MediaRequest = fixture.request,
    values: Partial<Reservation> = {},
    key = crypto.randomUUID(),
  ) {
    const input: Reservation = {
      ...owner,
      jobId: crypto.randomUUID(),
      request,
      providerAccountId,
      provider: "simulated",
      model: "fixture",
      unit: "request",
      units: 1,
      estimatedMicros: 120_000,
      ...values,
    };
    const { jobId } = input;
    await validateMediaAssets(db, input);
    const provider = StudioProvider.parse(input.provider);
    if (provider !== "simulated") input.credentialVersion ??= credentialVersion;
    const row = {
      id: jobId,
      accountId,
      requestKey: key,
      request: request as AiRequest,
      heldCredits: cost,
      provider: input.provider,
      creditsPer1000: 0,
      snapshot: {
        version: crypto.randomUUID(),
        quality: "Standard",
        model: input.model,
        ...(input.mapping && { mapping: input.mapping }),
        provider,
        providerAccountId,
        credentialVersion: input.credentialVersion,
        refundPercent: 75,
        refundSource: "model" as const,
        digest: "test",
        units: input.units,
        price: {
          unit: "request" as const,
          per: 1,
          costMicros: input.estimatedMicros,
          manualCredits: cost,
          formula: null,
        },
        formula: { method: "margin" as const, basisPoints: 2000 },
        creditsPerUsd: 200000,
        estimatedMicros: input.estimatedMicros,
        plan: "pro" as const,
      },
    };
    // Kể cả adapter giả cũng phải qua điều kiện D1 với đúng kết nối và bản công bố.
    const { snapshot } = row;
    const visual = isVisual(row.request) ? row.request.input : undefined;
    catalog.push({
      capability: row.request.capability,
      quality: snapshot.quality,
      model: input.model,
      mapping: input.mapping,
      providerAccountId,
      isDefault: true,
      enabled: true,
      evidence: "Thử",
      price: snapshot.price,
      refundPercent: null,
      aspectRatios: visual?.aspectRatio ? [visual.aspectRatio] : [],
      resolutions: visual?.resolution ? [visual.resolution] : [],
      durationsMs: visual?.durationMs ? [visual.durationMs] : [],
      roles: visual?.assets?.map((a) => a.role) ?? [],
      maxReferences: visual?.assets?.length ?? 0,
      allowAudio: !!visual?.includeAudio,
      maxCount: visual?.count ?? 1,
    });
    await db.batch([
      db
        .insert(providerAccounts)
        .values({
          id: providerAccountId,
          appId: owner.appId,
          environment: env.ENVIRONMENT,
          provider,
          label: "Thử",
          enabled: true,
          revision: 1,
          secretVersion: input.credentialVersion,
        })
        .onConflictDoNothing(),
      db
        .insert(modelApprovals)
        .values({
          providerAccountId,
          model: input.model,
          capability: row.request.capability,
          mapping: mappingKey(input.mapping),
          actor: "test",
        })
        .onConflictDoNothing(),
      db.insert(studioVersions).values({
        id: snapshot.version,
        appId: owner.appId,
        scope: "catalog",
        revision: catalog.length,
        published: true,
        settings: {
          scope: "catalog",
          value: {
            enabled: true,
            creditsPerUsd: 200000,
            formula: snapshot.formula,
            providerRefunds: [],
            models: [...catalog],
          },
        },
        actor: "test",
        reason: "Thử",
      }),
    ]);
    await db.batch([
      db.insert(aiJobs).values(row),
      db
        .update(creditAccounts)
        .set({ balance: sql`balance - ${cost}` })
        .where(eq(creditAccounts.id, accountId)),
      db.insert(creditEntries).values({ jobId, accountId, key: "hold:" + jobId, kind: "hold", amount: -cost }),
      ...reserveMediaStatements(db, input),
    ]);
    return jobId;
  }

  const settle = vi.fn(async (database: Db, input: MediaSettlement) => {
    const { jobId, resultKey, outcome } = input;
    const charge = outcome === "success" ? cost : outcome === "billed_failure" ? 80_000 : 0;
    if ((await job(jobId))?.chargedCredits != null) return false;
    await database.batch([
      database
        .update(aiJobs)
        .set({
          status: outcome === "success" ? "succeeded" : "failed",
          resultKey,
          finishedAt: new Date(),
          chargedCredits: charge,
        })
        .where(and(eq(aiJobs.id, jobId), isNull(aiJobs.chargedCredits))),
      database
        .update(creditAccounts)
        .set({ balance: sql`balance + ${cost - charge}` })
        .where(eq(creditAccounts.id, accountId)),
      database
        .insert(creditEntries)
        .values({ accountId, jobId, key: "settle:" + jobId, kind: "settle", amount: cost - charge }),
    ]);
    return true;
  });
  const canSubmit = vi.fn<MediaRuntime["canSubmit"]>(async () => true);
  const loadCredential = vi.fn<MediaRuntime["loadCredential"]>(async () => "");
  const runtime = { ...mediaRuntime, settleManagedJob: settle, canSubmit, loadCredential };
  const submit = vi.fn<MediaProvider["submit"]>(async () => ({ status: "complete", files: [picture()] }));
  const poll = vi.fn<MediaProvider["poll"]>(async (): Promise<Receipt> => ({ ...wait, status: "complete" }));
  const fetch = vi.fn<MediaProvider["fetch"]>(async () => [movie()]);
  const provider = vi.fn<typeof mediaProvider>(() => ({ submit, poll, fetch }));
  return {
    owner,
    slug,
    token,
    accountId,
    safety,
    admit,
    settle,
    canSubmit,
    loadCredential,
    providerAccountId,
    submit,
    poll,
    fetch,
    provider,
    deps: { runtime, provider },
  };
}
