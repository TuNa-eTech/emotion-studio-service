import {
  AiRequest,
  type AiKind,
  type AiQuote,
  type CreateAiJob,
  type PlannedAsset,
  type QuoteInput,
  isVisual,
} from "@app-hub/contracts";
import { and, eq, sql } from "drizzle-orm";
import { billableUnits, countUnits, creditsFor, preview, priceOf, unsupported } from "../ai/pricing.ts";
import type { Providers } from "../ai/registry.ts";
import type { Db } from "../db/client.ts";
import { aiJobs, aiQuotes, creditAccounts, deniedIntents, type JobSnapshot } from "../db/schema/index.ts";
import { AppError, isUniqueViolation } from "../lib/errors.ts";
import { connections, loadCredential } from "./connections.ts";
import { constraintNamed, guard, stale } from "./ledger.ts";
import { media, paused } from "./media-port.ts";
import { admissionRace, checkFunds, checkPlan, dbTime, readWallet, reserve, type Wallet } from "./studio-access.ts";
import { approvals } from "./model-approvals.ts";
import { activeModels, compatible } from "./studio-config.ts";
import { currentVersion } from "./studio-versions.ts";

type Owner = { appId: string; userId: string };
const expired = () => new AppError("quote_expired", "Báo giá đã thay đổi hoặc hết hạn, hãy lấy báo giá mới");
const invalidAsset = () => new AppError("invalid_asset", "Tư liệu không phù hợp hoặc đã hết hạn");
const kindOf = (r: AiRequest): AiKind =>
  r.capability.startsWith("image.") ? "image" : r.capability.startsWith("video.") ? "video" : "audio";

export function lookupJob(db: Db, { appId, userId }: Owner, key: string) {
  return db
    .select({ job: aiJobs })
    .from(aiJobs)
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .where(and(eq(creditAccounts.appId, appId), eq(creditAccounts.userId, userId), eq(aiJobs.requestKey, key)))
    .get();
}

/** Zod cố định thứ tự trường và chuẩn hóa văn bản. Thứ tự tư liệu có ý nghĩa nên luôn giữ nguyên. */
async function digest(request: AiRequest) {
  const bytes = new TextEncoder().encode(JSON.stringify(AiRequest.parse(request)));
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
}

async function existingJob(db: Db, owner: Owner, input: CreateAiJob) {
  const row = await lookupJob(db, owner, input.requestKey);
  if (!row) return;
  if (row.job.snapshot?.agent) throw new AppError("request_key_conflict", "Mã yêu cầu đã dùng cho Emotion");
  const previous = row.job.snapshot?.digest ?? (await digest(row.job.request));
  if (previous !== (await digest(input.request)))
    throw new AppError("request_key_conflict", "Mã yêu cầu đã dùng cho nội dung khác");
  return row.job;
}

function plannedRequest({ request, preflight, plannedAssets }: QuoteInput): AiRequest {
  if (!plannedAssets) return request;
  if (!preflight || !isVisual(request) || request.input.assets?.length) throw invalidAsset();
  return {
    ...request,
    input: { ...request.input, assets: plannedAssets.map(({ role }) => ({ role, assetId: crypto.randomUUID() })) },
  };
}

function validateRoles(request: AiRequest, assets: PlannedAsset[]) {
  const cap = request.capability;
  const count = (role: PlannedAsset["role"]) => assets.filter((a) => a.role === role).length;
  if (
    count("first") > 1 ||
    count("last") > count("first") ||
    (cap === "image.edit.v1"
      ? count("reference") + count("source") === 0 || count("source") > 1
      : count("source") !== Number(cap === "video.edit.v1" || cap === "video.extend.v1"))
  )
    throw invalidAsset();
  for (const asset of assets) {
    const video = asset.role === "video_reference" || (asset.role === "source" && cap !== "image.edit.v1");
    if (
      video !== (asset.mimeType === "video/mp4") ||
      (!video && asset.sizeBytes > 8 * 1024 * 1024) ||
      (video && !asset.durationMs)
    )
      throw invalidAsset();
  }
}

async function evaluate(env: Env, db: Db, w: Wallet, input: QuoteInput) {
  checkPlan(w);
  const version = w.catalog;
  if (!version || version.settings.scope !== "catalog") throw paused();
  const { appId, userId } = w;
  const request = plannedRequest(input);
  const catalog = version.settings.value;
  const quality = isVisual(request) ? request.input.quality : undefined;
  const options = activeModels(catalog, await connections(env, db, appId), await approvals(env, db, appId));
  if (!options.length) throw paused();
  const choices = options.filter(
    ({ model }) => compatible(model, request) && (quality ? model.quality === quality : model.isDefault),
  );
  if (choices.length !== 1) throw unsupported();
  const { account, model } = choices[0]!;
  const selected = isVisual(request) ? { ...request, input: { ...request.input, quality: model.quality } } : request;
  const { mapping } = model;
  if (!media.supportsMedia({ provider: account.provider, model: model.model, mapping, request: selected }))
    throw unsupported();
  const assets: PlannedAsset[] = [];
  if (input.plannedAssets) assets.push(...input.plannedAssets);
  else if (isVisual(request) && request.input.assets?.length) {
    const valid = await media
      .validateMediaAssets(db, { appId, userId, request: selected, provider: account.provider })
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === "invalid_state") throw invalidAsset();
        throw error;
      });
    if (valid.length !== request.input.assets.length) throw invalidAsset();
    for (const [index, file] of valid.entries()) {
      const ref = request.input.assets[index]!;
      if (
        file.assetId !== ref.assetId ||
        file.role !== ref.role ||
        !(Date.parse(file.expiresAt) > Date.now()) ||
        (file.mimeType !== "video/mp4" && file.mimeType !== "image/png" && file.mimeType !== "image/jpeg")
      )
        throw invalidAsset();
      assets.push({ ...file, mimeType: file.mimeType });
    }
  }
  validateRoles(request, assets);
  const units = billableUnits(request, model.price.unit, assets);
  const price = preview(catalog, model, units);
  const funds = checkFunds(w, kindOf(request), price.credits);
  const snapshot: JobSnapshot = {
    plan: w.access.plan,
    version: version.id,
    quality: model.quality,
    model: model.model,
    ...(mapping && { mapping }),
    provider: account.provider,
    providerAccountId: account.id,
    credentialVersion: account.secretVersion ?? undefined,
    estimatedMicros: price.estimatedMicros,
    digest: await digest(input.request),
    units,
    price: model.price,
    formula: model.price.formula ?? catalog.formula,
    creditsPerUsd: catalog.creditsPerUsd,
    refundPercent: price.refundPercent,
    refundSource: price.refundSource,
  };
  return { snapshot, requiredCredits: price.credits, availableCredits: funds.available, revision: account.revision, selected };
}

async function denied(db: Db, w: Wallet, input: QuoteInput, error: unknown) {
  if (
    !(error instanceof AppError) ||
    !input.requestKey ||
    !["insufficient_credit", "trial_quota_exhausted", "trial_disabled", "plan_required"].includes(error.code)
  )
    return;
  await db
    .insert(deniedIntents)
    .values({
      accountId: w.account.id,
      requestKey: input.requestKey,
      capability: input.request.capability,
      code: error.code,
      requiredCredits: error.details.requiredCredits,
      availableCredits: error.details.availableCredits,
    })
    .onConflictDoNothing();
}

export async function quote(env: Env, db: Db, owner: Owner, input: QuoteInput): Promise<AiQuote> {
  const w = await readWallet(db, owner.appId, owner.userId);
  try {
    const {
      requiredCredits,
      availableCredits,
      snapshot: { digest, quality, refundPercent, version },
    } = await evaluate(env, db, w, input);
    const quoteId = crypto.randomUUID(),
      expiresAt = new Date(Date.now() + 5 * 60_000);
    // Ước tính chỉ hiển thị. Không thể dùng mã tạm để tạo job.
    if (!input.preflight) {
      const insert = db
        .insert(aiQuotes)
        .values({
          id: quoteId,
          accountId: w.account.id,
          requestKey: input.requestKey,
          requiredCredits,
          quality,
          refundPercent,
          version,
          digest,
          expiresAt,
        });
      await db.batch([guard(db, currentVersion(owner.appId, "catalog", version)), insert]);
    }
    return {
      quoteId,
      requiredCredits,
      quality,
      refundPercent,
      availableCredits,
      expiresAt: expiresAt.toISOString(),
      preflight: !!input.preflight,
    };
  } catch (e) {
    if (stale(e)) throw expired();
    await denied(db, w, input, e);
    throw e;
  }
}

async function commitManaged(env: Env, db: Db, w: Wallet, input: CreateAiJob) {
  const { appId, userId } = w;
  const { quoteId, request, requestKey } = input;
  checkPlan(w);
  if (!quoteId) throw expired();
  const q = await db
    .select()
    .from(aiQuotes)
    .where(and(eq(aiQuotes.id, quoteId), eq(aiQuotes.accountId, w.account.id)))
    .get();
  if (
    !q ||
    q.expiresAt.getTime() <= Date.now() ||
    (q.requestKey && q.requestKey !== requestKey) ||
    q.version !== w.catalog?.id ||
    q.digest !== (await digest(request))
  )
    throw expired();
  if (
    await db
      .select({ id: aiJobs.id })
      .from(aiJobs)
      .where(and(eq(aiJobs.quoteId, quoteId), eq(aiJobs.accountId, w.account.id)))
      .get()
  )
    throw expired();
  const { requiredCredits, snapshot, revision, selected } = await evaluate(env, db, w, input);
  if (
    q.requiredCredits !== requiredCredits ||
    q.quality !== snapshot.quality ||
    q.refundPercent !== snapshot.refundPercent
  )
    throw expired();
  await loadCredential(env, db, { ...snapshot, appId });
  const id = crypto.randomUUID();
  const outbox = media.reserveMediaStatements(db, {
    jobId: id,
    appId,
    userId,
    request: selected,
    provider: snapshot.provider,
    providerAccountId: snapshot.providerAccountId,
    unit: snapshot.price.unit,
    units: snapshot.units,
    model: snapshot.model,
    mapping: snapshot.mapping,
    credentialVersion: snapshot.credentialVersion,
    estimatedMicros: snapshot.estimatedMicros,
  });
  if (!outbox.length) throw paused();
  const [rows] = await db.batch([
    db
      .insert(aiJobs)
      .values({
        id,
        accountId: w.account.id,
        requestKey,
        quoteId,
        request: selected,
        snapshot,
        provider: snapshot.provider,
        creditsPer1000: 0,
        heldCredits: requiredCredits,
      })
      .returning(),
    guard(
      db,
      sql`${currentVersion(appId, "catalog", snapshot.version)} AND ${dbTime}<${q.expiresAt.getTime()} AND
      EXISTS (SELECT 1 FROM provider_accounts WHERE appId=${appId} AND id=${snapshot.providerAccountId}
        AND enabled=1 AND revision=${revision})`,
    ),
    ...reserve(db, w, id, requiredCredits, kindOf(request)),
    ...outbox,
  ]);
  return rows[0]!;
}

async function commitLegacy(env: Env, db: Db, w: Wallet, input: CreateAiJob, providers: Providers) {
  const { request, requestKey } = input;
  if (
    isVisual(request) ||
    (env.ENVIRONMENT !== "development" && env.ENVIRONMENT !== "test") ||
    w.catalog ||
    w.access.plan !== "free" ||
    !w.verified
  )
    throw paused();
  const { provider, creditsPer1000 } = priceOf(request);
  if (!providers[provider]) throw new AppError("invalid_state", "Tính năng AI này chưa được bật");
  const heldCredits = creditsFor(countUnits(request), creditsPer1000),
    id = crypto.randomUUID();
  const [rows] = await db.batch([
    db
      .insert(aiJobs)
      .values({ id, accountId: w.account.id, requestKey, request, provider, creditsPer1000, heldCredits })
      .returning(),
    guard(db, currentVersion(w.appId, "catalog", null)),
    ...reserve(db, w, id, heldCredits, "audio", true),
  ]);
  return rows[0]!;
}

export async function admit(env: Env, db: Db, owner: Owner, input: CreateAiJob, providers: Providers) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const previous = await existingJob(db, owner, input);
    if (previous) return { job: previous, fresh: false };
    const w = await readWallet(db, owner.appId, owner.userId);
    try {
      const legacy =
        !input.quoteId &&
        !isVisual(input.request) &&
        !w.catalog &&
        w.access.plan === "free" &&
        (env.ENVIRONMENT === "development" || env.ENVIRONMENT === "test");
      const job = legacy ? await commitLegacy(env, db, w, input, providers) : await commitManaged(env, db, w, input);
      return { job, fresh: true };
    } catch (error) {
      const winner = await existingJob(db, owner, input);
      if (winner) return { job: winner, fresh: false };
      if (admissionRace(error)) continue;
      if (constraintNamed(error, "media_budget_required")) throw paused();
      if (constraintNamed(error, "media_asset_required")) throw invalidAsset();
      if (isUniqueViolation(error) && constraintNamed(error, "ai_jobs.quoteId")) throw expired();
      await denied(db, w, input, error);
      throw error;
    }
  }
  throw new AppError("conflict", "Ví thay đổi liên tục, hãy kiểm tra lại yêu cầu");
}
