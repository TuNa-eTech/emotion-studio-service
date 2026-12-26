import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { checkAssets, parseMedia, type MediaRequest, type VerifiedAsset } from "../ai/media-options.ts";
import type { Db } from "../db/client.ts";
import { aiJobs, creditAccounts, mediaAssets, mediaJobAssets, mediaOutputs } from "../db/schema/index.ts";
import { notFound } from "../lib/errors.ts";
import { DELIVERY_WINDOW, invalidAsset, privateKey, toAsset } from "./media-assets.ts";
import type { Owner } from "./media-runtime.ts";

export async function validateMediaAssets(db: Db, input: Owner & { request: MediaRequest; provider?: string }) {
  const data = parseMedia(input.request);
  if (!data.assets.length) return [];
  const rows = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.appId, input.appId),
        eq(mediaAssets.userId, input.userId),
        eq(mediaAssets.state, "ready"),
        gt(mediaAssets.expiresAt, new Date()),
        inArray(
          mediaAssets.id,
          data.assets.map((ref) => ref.assetId),
        ),
      ),
    );
  const verified = data.assets.map((ref) => {
    const row = rows.find((r) => r.id === ref.assetId);
    if (!row || row.key !== privateKey(row.id)) throw invalidAsset();
    return { ...toAsset(row), role: ref.role };
  });
  checkAssets(data, verified, input.provider);
  return verified;
}

type JobRef = Owner & { jobId: string };
const ownedJob = (ref: JobRef) =>
  and(eq(aiJobs.id, ref.jobId), eq(creditAccounts.userId, ref.userId), eq(creditAccounts.appId, ref.appId));

export async function readBoundAssets(env: Env, db: Db, ref: JobRef & { request: MediaRequest; provider: string }) {
  const data = parseMedia(ref.request);
  if (!data.assets.length) return [];
  // Một tệp đã buộc với job được phép hoàn thành sau khi hết hạn nhận job mới.
  const rows = await db
    .select({ asset: mediaAssets, binding: mediaJobAssets })
    .from(mediaJobAssets)
    .innerJoin(mediaAssets, eq(mediaJobAssets.assetId, mediaAssets.id))
    .where(
      and(eq(mediaJobAssets.jobId, ref.jobId), eq(mediaAssets.appId, ref.appId), eq(mediaAssets.userId, ref.userId)),
    )
    .orderBy(asc(mediaJobAssets.position));
  const verified: VerifiedAsset[] = rows.map(({ asset, binding }, index) => {
    const role = data.assets[index]?.role;
    if (
      !role ||
      role !== binding.role ||
      binding.position !== index ||
      binding.sha256 !== asset.metadata?.sha256 ||
      asset.key !== privateKey(asset.id)
    )
      throw invalidAsset();
    return { ...toAsset(asset), role };
  });
  checkAssets(data, verified, ref.provider);
  const files = [];
  for (const metadata of verified) {
    const object = await env.FILES.get(privateKey(metadata.assetId));
    if (!object || object.size !== metadata.sizeBytes) throw invalidAsset();
    const bytes = new Uint8Array(await object.arrayBuffer());
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
    if (hash !== rows[files.length]?.binding.sha256) throw invalidAsset();
    files.push({ ...metadata, bytes });
  }
  return files;
}

function outputQuery(db: Db, input: JobRef, index?: number) {
  return db
    .select({ output: mediaOutputs, finishedAt: aiJobs.finishedAt })
    .from(mediaOutputs)
    .innerJoin(aiJobs, eq(mediaOutputs.jobId, aiJobs.id))
    .innerJoin(creditAccounts, eq(aiJobs.accountId, creditAccounts.id))
    .where(
      and(
        ownedJob(input),
        eq(aiJobs.status, "succeeded"),
        // Dùng cùng mốc quyết toán cho danh sách và tải. Hoãn dọn tệp không gia hạn quyền tải.
        gt(aiJobs.finishedAt, new Date(Date.now() - DELIVERY_WINDOW)),
        index === undefined ? undefined : eq(mediaOutputs.position, index),
      ),
    )
    .orderBy(asc(mediaOutputs.position));
}

function kindFor(mime: string): "video" | "image" | "audio" {
  return mime === "video/mp4" ? "video" : mime === "audio/wav" ? "audio" : "image";
}

export async function listMediaOutputs(db: Db, input: JobRef & { resultUrl: string }) {
  return (await outputQuery(db, input)).flatMap(({ output, finishedAt }) => {
    const { metadata, mimeType, extensionMode, sourceDurationMs } = output;
    if (!metadata || !mimeType || !finishedAt) return [];
    const url = new URL(input.resultUrl);
    url.searchParams.set("index", String(output.position));
    return [
      {
        index: output.position,
        mimeType,
        resultUrl: url.href,
        kind: kindFor(mimeType),
        width: metadata.width || null,
        height: metadata.height || null,
        durationMs: metadata.durationMs,
        hasAudio: metadata.hasAudio,
        expiresAt: new Date(finishedAt.getTime() + DELIVERY_WINDOW).toISOString(),
        ...(extensionMode && { extensionMode }),
        ...(sourceDurationMs && { sourceDurationMs }),
      },
    ];
  });
}

export async function serveMediaResult(env: Env, db: Db, input: JobRef & { index: number }) {
  const row = await outputQuery(db, input, input.index).get();
  if (
    !row?.output.mimeType ||
    !row.output.metadata ||
    row.output.key !== `ai-private/outputs/${input.jobId}/${input.index}`
  )
    throw notFound("kết quả");
  const object = await env.FILES.get(row.output.key);
  if (!object || object.size !== row.output.sizeBytes) throw notFound("kết quả");
  return new Response(object.body, {
    headers: {
      "Content-Length": String(object.size),
      "Content-Type": row.output.mimeType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
