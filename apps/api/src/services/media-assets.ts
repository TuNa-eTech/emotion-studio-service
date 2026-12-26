import { AI_PART_BYTES, ErrorCode, type AiAsset, type StartAiUpload } from "@app-hub/contracts";
import { and, asc, eq, gt, inArray, lte, ne, notExists, sql } from "drizzle-orm";
import { inspectObject, InvalidMedia } from "../ai/media-metadata.ts";
import type { Db } from "../db/client.ts";
import { aiJobs, mediaAssets, mediaJobAssets, mediaOutputs, mediaParts } from "../db/schema/index.ts";
import { AppError, isCheckViolation, notFound } from "../lib/errors.ts";
import type { MediaRuntime, Owner } from "./media-runtime.ts";

export const HOUR = 3_600_000;
const MAX_BYTES_PER_USER = 128 * 1024 * 1024;
export const privateKey = (id: string) => `ai-private/inputs/${id}`;
type UploadRef = Owner & { id: string };
type AssetRow = typeof mediaAssets.$inferSelect;

export const invalidAsset = () =>
  new AppError(
    ErrorCode.safeParse("invalid_asset").data ?? "invalid_state",
    "Tệp không hợp lệ, đã hết hạn hoặc chưa sẵn sàng",
  );

export function toAsset(row: AssetRow): AiAsset {
  const data = row.metadata;
  if (!data || data.codec === "pcm" || row.state !== "ready") throw invalidAsset();
  return {
    assetId: row.id,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    codec: data.codec,
    width: data.width,
    height: data.height,
    durationMs: data.durationMs,
    hasAudio: data.hasAudio,
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function startAsset(
  env: Env,
  db: Db,
  input: Owner & StartAiUpload,
  gate: MediaRuntime["requireAiAccess"],
) {
  const { appId, userId, sizeBytes, mimeType } = input;
  await gate(db, appId, userId, env);
  const id = crypto.randomUUID();
  const key = privateKey(id);
  const expiresAt = new Date(Date.now() + HOUR);
  // Giới hạn số phiên và tổng dung lượng trong chính câu INSERT, kể cả khi tải đồng thời.
  const limitedSize = sql<number>`(SELECT CASE WHEN COUNT(*) < 16 AND
    COALESCE(SUM(sizeBytes), 0) + ${sizeBytes} <= ${MAX_BYTES_PER_USER}
    THEN ${sizeBytes} ELSE 0 END FROM media_assets
    WHERE appId = ${appId} AND userId = ${userId})`;
  try {
    await db.insert(mediaAssets).values({
      id,
      key,
      appId,
      userId,
      sizeBytes: limitedSize,
      mimeType,
      expiresAt,
      state: "uploading",
    });
  } catch (error) {
    if (isCheckViolation(error)) throw new AppError("invalid_state", "Đã đạt giới hạn tải lên");
    throw error;
  }
  const upload = await env.FILES.createMultipartUpload(key, { httpMetadata: { contentType: mimeType } });
  try {
    await db.update(mediaAssets).set({ uploadId: upload.uploadId }).where(eq(mediaAssets.id, id));
  } catch {
    await upload.abort();
    throw invalidAsset();
  }
  return { id, partSize: AI_PART_BYTES, expiresAt: expiresAt.toISOString() };
}

async function owned(db: Db, input: UploadRef) {
  const row = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.id, input.id),
        eq(mediaAssets.userId, input.userId),
        eq(mediaAssets.appId, input.appId),
        gt(mediaAssets.expiresAt, new Date()),
        ne(mediaAssets.state, "deleting"),
      ),
    )
    .get();
  if (!row || row.key !== privateKey(row.id)) throw notFound("phiên tải");
  return row;
}

export async function putAssetPart(
  env: Env,
  db: Db,
  input: UploadRef & {
    part: number;
    size: number;
    body: ReadableStream;
  },
) {
  const row = await owned(db, input);
  if (!row.uploadId || row.state !== "uploading") throw invalidAsset();
  const { part, size } = input;
  const expected = Math.min(AI_PART_BYTES, row.sizeBytes - (part - 1) * AI_PART_BYTES);
  if (!Number.isSafeInteger(part) || part < 1 || expected < 1 || size !== expected) {
    throw new AppError("bad_request", "Sai số phần hoặc độ dài phần");
  }
  const upload = env.FILES.resumeMultipartUpload(row.key, row.uploadId);
  const { etag } = await upload.uploadPart(part, input.body.pipeThrough(new FixedLengthStream(size)));
  await db
    .insert(mediaParts)
    .values({ assetId: row.id, partNumber: part, etag })
    .onConflictDoUpdate({ target: [mediaParts.assetId, mediaParts.partNumber], set: { etag } });
  return { part };
}

export async function completeAsset(env: Env, db: Db, input: UploadRef) {
  const row = await owned(db, input);
  if (row.state === "ready") return toAsset(row);
  if (!row.uploadId) throw invalidAsset();
  const parts = await db
    .select({ partNumber: mediaParts.partNumber, etag: mediaParts.etag })
    .from(mediaParts)
    .where(eq(mediaParts.assetId, row.id))
    .orderBy(asc(mediaParts.partNumber));
  if (parts.length !== Math.ceil(row.sizeBytes / AI_PART_BYTES) || parts.some((p, i) => p.partNumber !== i + 1)) {
    throw new AppError("bad_request", "Chưa nhận đủ các phần");
  }
  const checking = and(eq(mediaAssets.id, row.id), eq(mediaAssets.state, "checking"));
  if (row.state === "uploading") {
    await db
      .update(mediaAssets)
      .set({ state: "checking" })
      .where(and(eq(mediaAssets.id, row.id), eq(mediaAssets.state, "uploading")));
  }
  // Nếu Worker dừng sau complete(), lần sau đọc lại chính đối tượng bất biến này.
  let object = await env.FILES.head(row.key);
  if (!object) {
    try {
      object = await env.FILES.resumeMultipartUpload(row.key, row.uploadId).complete(parts);
    } catch {
      object = await env.FILES.head(row.key);
      if (!object) {
        await db.update(mediaAssets).set({ state: "uploading" }).where(checking);
        throw invalidAsset();
      }
    }
  }
  try {
    if (object.size !== row.sizeBytes) throw new InvalidMedia();
    const { metadata } = await inspectObject(env.FILES, row.key, row.mimeType);
    await db
      .update(mediaAssets)
      .set({
        state: "ready",
        uploadId: null,
        metadata,
        expiresAt: new Date(Date.now() + 24 * HOUR),
      })
      .where(and(checking, gt(mediaAssets.expiresAt, new Date())));
    return toAsset(await owned(db, input));
  } catch (error) {
    if (!(error instanceof InvalidMedia)) throw error;
    await db
      .update(mediaAssets)
      .set({ state: "deleting", uploadId: null, expiresAt: new Date(0) })
      .where(checking);
    await env.FILES.delete(row.key);
    throw invalidAsset();
  }
}

const unused = (db: Db) =>
  notExists(
    db
      .select({ id: mediaJobAssets.jobId })
      .from(mediaJobAssets)
      .innerJoin(aiJobs, eq(aiJobs.id, mediaJobAssets.jobId))
      .where(
        and(eq(mediaJobAssets.assetId, mediaAssets.id), inArray(aiJobs.status, ["queued", "running", "needs_review"])),
      ),
  );

async function removeAsset(env: Env, db: Db, row: AssetRow) {
  if (row.uploadId && !(await env.FILES.head(row.key))) {
    const multipart = env.FILES.resumeMultipartUpload(row.key, row.uploadId);
    await multipart.abort();
  }
  await env.FILES.delete(row.key);
  await db.delete(mediaAssets).where(and(eq(mediaAssets.id, row.id), eq(mediaAssets.state, "deleting")));
}

export async function cancelAsset(env: Env, db: Db, input: UploadRef) {
  const row = await owned(db, input);
  const discarded = await db
    .update(mediaAssets)
    .set({ state: "deleting", expiresAt: new Date(0) })
    .where(and(eq(mediaAssets.id, row.id), eq(mediaAssets.state, "uploading")))
    .returning()
    .get();
  if (!discarded) throw invalidAsset();
  await removeAsset(env, db, discarded);
}

export async function sweepMediaFiles(env: Env, db: Db, now = new Date()) {
  const expired = and(lte(mediaAssets.expiresAt, now), unused(db));
  const ids = db
    .select({ id: mediaAssets.id })
    .from(mediaAssets)
    .where(expired)
    .orderBy(mediaAssets.expiresAt)
    .limit(16);
  const stale = await db.update(mediaAssets).set({ state: "deleting" }).where(inArray(mediaAssets.id, ids)).returning();
  for (const row of stale) await removeAsset(env, db, row);
  const outputs = await db
    .select({ key: mediaOutputs.key })
    .from(mediaOutputs)
    .innerJoin(aiJobs, eq(aiJobs.id, mediaOutputs.jobId))
    .where(and(lte(mediaOutputs.expiresAt, now), inArray(aiJobs.status, ["failed", "succeeded"])))
    .limit(32);
  if (!outputs.length) return;
  const keys = outputs.map((o) => o.key);
  await env.FILES.delete(keys);
  await db.delete(mediaOutputs).where(inArray(mediaOutputs.key, keys));
}
