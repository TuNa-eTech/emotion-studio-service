import { inAudience } from "./studio-audience.ts";
import { guard, stale } from "./ledger.ts";
import { AppError } from "../lib/errors.ts";
import { type AiRequest, mappingKey, MediaSafety, type UpdateMediaSafety } from "@app-hub/contracts";
import { getTableColumns, and, eq, isNull, sql } from "drizzle-orm";
import { parseMedia, supportsMedia, unsupported, type MediaSelection } from "../ai/media-options.ts";
import type { Db } from "../db/client.ts";
import {
  aiJobs,
  type JobSnapshot,
  mediaJobAssets,
  mediaOutputs,
  mediaSafety,
  mediaSafetyAudit,
  mediaSteps,
  providerAccounts,
  providerCalls,
} from "../db/schema/index.ts";
import { HOUR } from "./media-assets.ts";
import type { Owner } from "./media-runtime.ts";
import { compatible } from "./studio-config.ts";
import { currentVersion, published } from "./studio-versions.ts";

const closed: MediaSafety = {
  revision: 0,
  paused: true,
  dailyMicros: 0,
  unknownCostLimitMicros: null,
  maxConcurrent: 1,
  maxPerMinute: 1,
};
// Nhật ký chỉ thêm, tăng đúng một lần trong cùng giao dịch với cấu hình.
const safetyRevision = (appId: string) => sql<number>`(SELECT COUNT(*) FROM media_safety_audit WHERE appId=${appId})`;
export async function readSafety(db: Db, appId: string) {
  const row = await db
    .select({ ...getTableColumns(mediaSafety), revision: safetyRevision(appId) })
    .from(mediaSafety)
    .where(eq(mediaSafety.appId, appId))
    .get();
  if (!row) return closed;
  const { paused, dailyMicros, maxConcurrent, maxPerMinute, unknownCostLimitMicros } = row;
  return { revision: row.revision, paused, dailyMicros, maxConcurrent, maxPerMinute, unknownCostLimitMicros };
}

export async function updateSafety(db: Db, appId: string, actor: string, change: UpdateMediaSafety) {
  const { reason, revision, ...value } = change;
  const saved = MediaSafety.parse({ ...value, revision: revision + 1 });
  // Mỗi lần tắt tạo một thế hệ khác. Bật lại không hồi sinh lệnh chưa gửi trước khi tắt.
  try {
    await db.batch([
      guard(db, sql`${safetyRevision(appId)}=${revision}`),
      db.insert(mediaSafetyAudit).values({ appId, actor, settings: saved, reason }),
      db
        .insert(mediaSafety)
        .values({ appId, ...value, epoch: value.paused ? 1 : 0 })
        .onConflictDoUpdate({
          target: mediaSafety.appId,
          set: { ...value, epoch: sql`${mediaSafety.epoch} + ${Number(value.paused)}` },
        }),
    ]);
  } catch (e) {
    if (stale(e)) throw new AppError("conflict", "Giới hạn đã thay đổi, hãy tải lại");
    throw e;
  }
  return saved;
}

export type ProviderCall = typeof providerCalls.$inferSelect;
export function effectiveCost(call: Pick<ProviderCall, "submittedAt" | "actualMicros" | "estimatedMicros">) {
  if (!call.submittedAt) return { kind: "not_submitted" as const, micros: null };
  if (call.actualMicros !== null) return { kind: "actual" as const, micros: call.actualMicros };
  if (call.estimatedMicros !== null) return { kind: "estimate" as const, micros: call.estimatedMicros };
  return { kind: "unknown" as const, micros: null };
}

// Khoản chờ gửi được chuyển qua nửa đêm UTC. Khi đã gửi thì tính vào ngày gửi.
// Một lượt chỉ chiếm một giá trị, kể cả phí thực tế bằng 0 và lượt đã hoàn.
function risk(appId: string, now: number) {
  const day = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  return sql`(SELECT COALESCE(SUM(COALESCE(actualMicros, estimatedMicros, budgetMicros)), 0)
    FROM provider_calls WHERE appId = ${appId}
    AND (submittedAt >= ${day} OR (submittedAt IS NULL AND closedAt IS NULL)))`;
}

export type Reservation = Owner &
  MediaSelection & {
    jobId: string;
    providerAccountId: string;
    credentialVersion?: string;
    estimatedMicros: number | null;
    unit: string;
    units: number;
  };

/** Ghép vào batch tạo job, sau INSERT ai_jobs. CHECK được D1 kiểm tra khi thực thi. */
export function reserveMediaStatements(db: Db, reservation: Reservation) {
  if (!supportsMedia(reservation)) throw unsupported();
  const {
    appId,
    userId,
    jobId,
    provider,
    providerAccountId,
    model,
    credentialVersion,
    unit,
    units,
    estimatedMicros,
    request,
  } = reservation;
  if (
    !Number.isSafeInteger(units) ||
    units <= 0 ||
    (estimatedMicros !== null && (!Number.isSafeInteger(estimatedMicros) || estimatedMicros < 0))
  )
    throw unsupported();
  const input = parseMedia(request);
  const now = Date.now();
  const hold = sql`coalesce(${estimatedMicros}, s.unknownCostLimitMicros)`;
  const reservationAmount = sql<number>`COALESCE((SELECT ${hold} FROM media_safety s
    WHERE s.appId = ${appId} AND s.paused = 0 AND s.dailyMicros > 0
    AND ${risk(appId, now)} + ${hold} <= s.dailyMicros
    AND (SELECT COUNT(*) FROM provider_calls WHERE appId = ${appId} AND closedAt IS NULL) < s.maxConcurrent
    AND (SELECT COUNT(*) FROM provider_calls WHERE appId = ${appId} AND createdAt > ${now - 60_000}) < s.maxPerMinute
    AND EXISTS (SELECT 1 FROM ai_jobs j JOIN credit_accounts a ON a.id = j.accountId
      WHERE j.id = ${jobId} AND j.status = 'queued' AND a.userId = ${userId} AND a.appId = ${appId})
    ), -1)`;
  const deadline = new Date(now + 6 * HOUR);
  return [
    db.insert(providerCalls).values({
      jobId,
      appId,
      providerAccountId,
      provider,
      model,
      credentialVersion,
      unit,
      units,
      format: provider + ":" + input.kind + ":v1",
      estimatedMicros,
      createdAt: new Date(now),
      epoch: sql`COALESCE((SELECT epoch FROM media_safety WHERE appId = ${appId}), 0)`,
      budgetMicros: reservationAmount,
    }),
    db.insert(mediaSteps).values({ jobId, phase: "queued", nextAt: new Date(now), deadline }),
    ...input.assets.map(({ role, assetId }, position) => {
      const video = role === "video_reference" || (role === "source" && input.kind === "video");
      const audio = input.kind === "video" && input.includeAudio;
      const duration =
        role === "source" && input.kind === "video" && input.mode === "edit" ? input.durationMs : undefined;
      // Lặp lại điều kiện chủ, hạn, định dạng, âm thanh và thời lượng trong giao dịch.
      const conditions = sql`id = ${assetId} AND appId = ${appId} AND userId = ${userId}
        AND state = 'ready' AND expiresAt > CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER)
        AND (mimeType = 'video/mp4') = ${Number(video)}
        AND (${Number(!!audio)} OR json_extract(metadata, '$.hasAudio') = 0)
        AND (${duration ?? null} IS NULL OR json_extract(metadata, '$.durationMs') = ${duration ?? null})
        AND (${provider} != 'runway' OR (sizeBytes <= 3800000 AND
          (mimeType != 'video/mp4' OR json_extract(metadata, '$.durationMs') BETWEEN 2000 AND 45000)))`;
      return db.insert(mediaJobAssets).values({
        jobId,
        position,
        role,
        assetId,
        sha256: sql`coalesce((SELECT json_extract(metadata, '$.sha256') FROM media_assets WHERE ${conditions}), '')`,
        durationMs: sql`(SELECT json_extract(metadata, '$.durationMs') FROM media_assets WHERE id = ${assetId})`,
      });
    }),
    db.insert(mediaOutputs).values(
      Array.from({ length: input.count }, (_, position) => ({
        jobId,
        position,
        key: `ai-private/outputs/${jobId}/${position}`,
        expiresAt: deadline,
      })),
    ),
  ] as const;
}

/** Chụp phiên bản trước khi đọc khóa và hỏi core. Bản công bố chỉ ghi nối tiếp.
 * Cho phép đổi giá trước lần kiểm tra này, không đổi lựa chọn hay giá đã giữ.
 * Dùng điều kiện trả về ngay trong UPDATE cấp quyền POST, tuyệt đối không dùng cho GET. */
export async function dispatchGuard(
  env: Env,
  db: Db,
  call: ProviderCall,
  request: AiRequest,
  snapshot: JobSnapshot | null,
  userId: string,
) {
  const { appId, providerAccountId, provider, model, credentialVersion } = call;
  if (
    !snapshot ||
    snapshot.providerAccountId !== providerAccountId ||
    snapshot.provider !== provider ||
    snapshot.model !== model ||
    (snapshot.credentialVersion ?? null) !== credentialVersion
  )
    return null;
  const catalog = await published(db, appId, "catalog");
  if (
    catalog?.settings.scope !== "catalog" ||
    !catalog.settings.value.enabled ||
    !inAudience(catalog.settings.value, userId) ||
    !catalog.settings.value.models.some(
      (m) =>
        m.enabled &&
        m.providerAccountId === providerAccountId &&
        m.model === model &&
        mappingKey(m.mapping) === mappingKey(snapshot.mapping) &&
        m.quality === snapshot.quality &&
        compatible(m, request),
    )
  )
    return null;
  const account = await db
    .select({ revision: providerAccounts.revision })
    .from(providerAccounts)
    .where(
      and(
        eq(providerAccounts.id, providerAccountId),
        eq(providerAccounts.appId, appId),
        eq(providerAccounts.environment, env.ENVIRONMENT),
        eq(providerAccounts.enabled, true),
      ),
    )
    .get();
  if (!account) return null;
  return sql`${currentVersion(appId, "catalog", catalog.id)}
    AND EXISTS (SELECT 1 FROM provider_accounts a WHERE a.id=${providerAccountId}
      AND a.appId=${appId} AND a.environment=${env.ENVIRONMENT} AND a.provider=${provider}
      AND a.enabled=1 AND a.revision=${account.revision} AND a.secretVersion IS ${credentialVersion})
    AND (${provider} = 'simulated' OR EXISTS (SELECT 1 FROM model_approvals p
      WHERE p.providerAccountId=${providerAccountId} AND p.model=${model} AND p.capability=${request.capability}
        AND p.mapping=${mappingKey(snapshot.mapping)}))`;
}

/** Chốt quyền gửi ngay trước POST. Tắt khẩn cấp không ảnh hưởng quyền đọc job cũ. */
export function maySubmit(call: ProviderCall, now: number) {
  return sql`EXISTS(SELECT 1 FROM media_safety s WHERE s.appId = ${call.appId}
    AND s.paused = 0 AND s.epoch = ${call.epoch}
    AND s.dailyMicros > 0 AND ${risk(call.appId, now)} <= s.dailyMicros
    AND (SELECT COUNT(*) FROM provider_calls WHERE appId = ${call.appId} AND closedAt IS NULL) <= s.maxConcurrent
    AND (SELECT COUNT(*) FROM provider_calls WHERE appId = ${call.appId} AND submittedAt > ${now - 60_000}) < s.maxPerMinute
    AND (${call.estimatedMicros} IS NOT NULL OR s.unknownCostLimitMicros >= ${call.budgetMicros}))`;
}

/** Ghép đúng một hóa đơn với lần gọi đã gửi. Không dùng số tổng hoặc mã ngoài của tài khoản khác. */
export async function verifyCallCost(
  db: Db,
  input: {
    appId: string;
    providerAccountId: string;
    callId: string;
    externalId: string;
    micros: number;
    source: "provider" | "review";
  },
) {
  if (!Number.isSafeInteger(input.micros) || input.micros < 0) throw unsupported();
  const rows = await db
    .update(providerCalls)
    .set({
      actualMicros: input.micros,
      verifiedAt: new Date(),
      source: input.source,
    })
    .where(
      and(
        eq(providerCalls.id, input.callId),
        eq(providerCalls.appId, input.appId),
        eq(providerCalls.providerAccountId, input.providerAccountId),
        eq(providerCalls.externalId, input.externalId),
        isNull(providerCalls.actualMicros),
        sql`${providerCalls.submittedAt} IS NOT NULL`,
        // Không ghi đè chứng từ đang được xử lý giữa lần đọc cuối và lúc quyết toán.
        sql`EXISTS (SELECT 1 FROM ai_jobs WHERE id = ${providerCalls.jobId}
          AND status IN ('needs_review', 'failed', 'succeeded'))`,
      ),
    )
    .returning({ id: providerCalls.id });
  return rows.length === 1;
}

export const isMediaJob = sql`EXISTS (SELECT 1 FROM media_steps m WHERE m.jobId = ${aiJobs.id})`;
