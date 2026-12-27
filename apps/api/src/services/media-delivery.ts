import { AI_PART_BYTES } from "@app-hub/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import { byteLimit, inspectObject, InvalidMedia } from "../ai/media-metadata.ts";
import { imageDimensions, mappingOf, parseMedia, videoDimensions, type MediaSelection } from "../ai/media-options.ts";
import type { Delivery } from "../ai/media-provider.ts";
import type { Db } from "../db/client.ts";
import { mediaJobAssets, mediaOutputs } from "../db/schema/index.ts";
import { DELIVERY_WINDOW } from "./media-assets.ts";

// Luồng HTTP không nhất thiết có Content-Length. Giữ tối đa một phần 5 MiB,
// dừng và hủy multipart ngay khi số byte thật vượt trần.
export async function writeStream(bucket: R2Bucket, key: string, file: Delivery) {
  const limit = byteLimit(file.mimeType);
  const options = { httpMetadata: { contentType: file.mimeType } };
  let total = 0;
  let used = 0;
  const buffer = new Uint8Array(AI_PART_BYTES);
  let upload: R2MultipartUpload | undefined;
  const parts: R2UploadedPart[] = [];
  try {
    for await (const chunk of file.body) {
      total += chunk.length;
      if (total > limit) throw new InvalidMedia();
      for (let pos = 0; pos < chunk.length;) {
        const n = Math.min(chunk.length - pos, buffer.length - used);
        buffer.set(chunk.subarray(pos, pos + n), used);
        used += n;
        pos += n;
        if (used === buffer.length) {
          upload ??= await bucket.createMultipartUpload(key, options);
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
      }
    }
    if (!total) throw new InvalidMedia();
    const tail = buffer.subarray(0, used);
    if (!upload) await bucket.put(key, tail, options);
    else {
      if (used) parts.push(await upload.uploadPart(parts.length + 1, tail));
      await upload.complete(parts);
    }
  } catch (error) {
    await upload?.abort();
    throw error;
  }
}

type Target = MediaSelection & { jobId: string; lease: string };
export type MediaInfo = Awaited<ReturnType<typeof inspectObject>>["metadata"];

/** Phép kiểm tra chung cho kết quả của người dùng và lần chạy thử trong CMS. */
export function verify(target: MediaSelection, metadata: MediaInfo, source: number | null): "full" | "tail" | null {
  const data = parseMedia(target.request);
  const mapping = mappingOf(target);
  const { width, height, durationMs, codec, hasAudio } = metadata;
  const dimensions = width + "x" + height;
  if (data.kind === "image") {
    if (!["png", "jpeg"].includes(codec)) throw new InvalidMedia();
    if (target.provider === "vilao" && !mapping && dimensions !== imageDimensions(data)) throw new InvalidMedia();
  } else if (data.kind === "audio") {
    if (codec !== "pcm") throw new InvalidMedia();
  } else {
    if (codec !== "h264" || !durationMs) throw new InvalidMedia();
    if (target.provider === "runway" && hasAudio !== !!data.includeAudio) throw new InvalidMedia();
    const fromClip = data.mode === "extend" || data.mode === "edit";
    if (mapping && mapping.size !== "pixels") {
      // Không gửi số điểm ảnh nên chỉ so được chiều ngang hay dọc.
      const [w, h] = data.aspectRatio?.split(":").map(Number) ?? [];
      if (w && h && w > h !== width > height) throw new InvalidMedia();
    } else if (!fromClip || data.aspectRatio) {
      if (dimensions !== videoDimensions(data)) throw new InvalidMedia();
    } else if (Math.min(width, height) !== (data.resolution === "1080p" ? 1080 : 720)) throw new InvalidMedia();
    if (mapping?.fixedDuration) return null;
    // Chưa biết độ lệch của API tự khai báo; từ chối tệp lúc này là mất kết quả đã trả tiền.
    const tolerance = mapping ? 1000 : 100;
    const matches = (ms: number | null | undefined) => !!ms && Math.abs(durationMs - ms) <= tolerance;
    if (data.mode === "extend") {
      if (!source || !data.durationMs || source <= 200) throw new InvalidMedia();
      if (matches(source + data.durationMs)) return "full";
      if (matches(data.durationMs)) return "tail";
      throw new InvalidMedia();
    }
    if (!matches(data.mode === "edit" ? source : data.durationMs)) throw new InvalidMedia();
  }
  return null;
}

/** Dùng khóa đã cấp lúc nhận job. Nếu dừng sau ghi R2, đọc và xác minh lại
 * các khóa đó trước khi tra cứu dịch vụ, kể cả kết quả chỉ trả ngay một lần. */
export async function storeDelivery(env: Env, db: Db, target: Target, load?: () => Promise<Delivery[]>) {
  const { jobId, lease } = target;
  const rows = await db
    .select()
    .from(mediaOutputs)
    .where(eq(mediaOutputs.jobId, jobId))
    .orderBy(asc(mediaOutputs.position));
  const source = await db
    .select({ ms: mediaJobAssets.durationMs })
    .from(mediaJobAssets)
    .where(and(eq(mediaJobAssets.jobId, jobId), eq(mediaJobAssets.role, "source")))
    .get();
  const input = parseMedia(target.request);
  if (rows.length !== input.count || !rows[0]) throw new InvalidMedia();
  let files: Delivery[] | undefined;
  const verified = [];
  for (const row of rows) {
    if (row.position !== verified.length || row.key !== `ai-private/outputs/${jobId}/${row.position}`)
      throw new InvalidMedia();
    let object = await env.FILES.head(row.key);
    if (!object) {
      if (!load) throw new InvalidMedia();
      files ??= await load();
      const file = files[row.position];
      if (files.length !== rows.length || !file || !file.mimeType.startsWith(input.kind + "/"))
        throw new InvalidMedia();
      await writeStream(env.FILES, row.key, file);
      object = await env.FILES.head(row.key);
    }
    if (!object) throw new Error("Chưa đọc được kết quả đã lưu");
    const mimeType = object.httpMetadata?.contentType;
    if (!mimeType || !mimeType.startsWith(input.kind + "/")) throw new InvalidMedia();
    const { metadata, sizeBytes } = await inspectObject(env.FILES, row.key, mimeType, 90_000);
    if (row.metadata && row.metadata.sha256 !== metadata.sha256) throw new InvalidMedia();
    const extensionMode = verify(target, metadata, source?.ms ?? null);
    verified.push({ row, metadata, sizeBytes, mimeType, extensionMode });
  }
  const expiresAt = new Date(Date.now() + DELIVERY_WINDOW);
  const updates = verified.map(({ row, ...values }) =>
    db
      .update(mediaOutputs)
      .set({ ...values, sourceDurationMs: source?.ms ?? null, expiresAt })
      .where(
        and(
          eq(mediaOutputs.key, row.key),
          sql`EXISTS (SELECT 1 FROM media_steps
      WHERE jobId = ${jobId} AND lease = ${lease})`,
        ),
      )
      .returning({ key: mediaOutputs.key }),
  );
  const [first, ...rest] = updates;
  if (!first) throw new InvalidMedia();
  const saved = await db.batch([first, ...rest]);
  if (saved.some((result) => result.length !== 1)) throw new Error("Hết phiên xử lý");
  return rows[0].key;
}
