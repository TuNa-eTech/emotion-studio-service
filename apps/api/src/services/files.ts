import {
  type CompleteUpload,
  type CreateUpload,
  type StoredFile,
  UPLOAD_PART_SIZE,
  type Upload,
  type UploadedPart,
} from "@app-hub/contracts";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { files } from "../db/schema/index.ts";
import { AppError, notFound } from "../lib/errors.ts";

type FileRow = typeof files.$inferSelect;

export const toStoredFile = (row: FileRow, apiOrigin: string): StoredFile => ({
  id: row.id,
  filename: row.filename,
  contentType: row.contentType,
  size: row.size,
  sha256: row.sha256,
  url: `${apiOrigin}/files/${row.id}/${encodeURIComponent(row.filename)}`,
});

export async function startUpload(
  env: Env,
  db: Db,
  input: CreateUpload & { appId: string; appSlug: string; uploadedBy: string },
): Promise<Upload> {
  const { appSlug, ...values } = input;
  const id = crypto.randomUUID();
  const key = `${appSlug}/${id}`;
  const upload = await env.FILES.createMultipartUpload(key, { httpMetadata: { contentType: input.contentType } });
  await db.insert(files).values({ ...values, id, key, status: "uploading", uploadId: upload.uploadId });
  return { fileId: id, partSize: UPLOAD_PART_SIZE };
}

async function requireUpload(db: Db, appId: string, fileId: string) {
  const row = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.appId, appId)))
    .get();
  if (!row) throw notFound("file");
  if (row.status !== "uploading" || !row.uploadId) throw new AppError("invalid_state", "File này đã tải lên xong");
  return { ...row, uploadId: row.uploadId };
}

export async function uploadPart(
  env: Env,
  db: Db,
  input: { appId: string; fileId: string; partNumber: number; size: number; body: ReadableStream },
): Promise<UploadedPart> {
  if (!Number.isInteger(input.size) || input.size < 1 || input.size > UPLOAD_PART_SIZE) {
    throw new AppError("bad_request", `Mỗi phần phải từ 1 đến ${UPLOAD_PART_SIZE} byte và có Content-Length`);
  }
  const row = await requireUpload(db, input.appId, input.fileId);
  const upload = env.FILES.resumeMultipartUpload(row.key, row.uploadId);
  // R2 cần biết trước độ dài; stream đi qua service binding có thể đã mất thông tin này.
  const part = await upload.uploadPart(input.partNumber, input.body.pipeThrough(new FixedLengthStream(input.size)));
  return { partNumber: part.partNumber, etag: part.etag };
}

export async function completeUpload(
  env: Env,
  db: Db,
  input: CompleteUpload & { appId: string; fileId: string },
): Promise<StoredFile> {
  const row = await requireUpload(db, input.appId, input.fileId);
  const object = await env.FILES.resumeMultipartUpload(row.key, row.uploadId).complete(input.parts);
  if (object.size !== row.size) {
    await env.FILES.delete(row.key);
    await db.delete(files).where(eq(files.id, row.id));
    throw new AppError("invalid_state", `Nhận ${object.size} byte nhưng file khai báo ${row.size} byte. Hãy tải lại.`);
  }
  const ready = await db
    .update(files)
    .set({ status: "ready", uploadId: null })
    .where(eq(files.id, row.id))
    .returning()
    .get();
  return toStoredFile(ready, env.API_ORIGIN);
}

/** Chặn việc gắn file của app khác hoặc file chưa tải xong. */
export async function requireReadyFile(db: Db, appId: string, fileId: string): Promise<FileRow> {
  const row = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.appId, appId), eq(files.status, "ready")))
    .get();
  if (!row) throw notFound("file đã tải xong");
  return row;
}

export async function loadStoredFiles(db: Db, ids: string[], apiOrigin: string): Promise<Map<string, StoredFile>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(files).where(inArray(files.id, ids));
  return new Map(rows.map((row) => [row.id, toStoredFile(row, apiOrigin)]));
}

/** Trả nội dung file từ R2, có hỗ trợ tải tiếp (Range) và 304. */
export async function serveFile(env: Env, db: Db, fileId: string, request: Request): Promise<Response> {
  const row = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.status, "ready")))
    .get();
  if (!row) throw notFound("file");

  const object = await env.FILES.get(row.key, { range: request.headers, onlyIf: request.headers });
  if (!object) throw notFound("file");

  const headers = new Headers({
    "Accept-Ranges": "bytes",
    // Nội dung của một id không bao giờ đổi.
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Type": row.contentType,
    ETag: object.httpEtag,
    // File do người dùng tải lên chạy trên tên miền API: không cho trình duyệt đoán kiểu hay chạy script.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    "X-Content-Type-Options": "nosniff",
  });
  if (!/^(image|video|audio)\//.test(row.contentType)) {
    headers.set("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  }
  if (!("body" in object)) {
    const notModified = request.headers.has("If-None-Match") || request.headers.has("If-Modified-Since");
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }

  const range = request.headers.has("Range") ? resolveRange(object.range, object.size) : undefined;
  if (!range) {
    headers.set("Content-Length", String(object.size));
    return new Response(object.body, { headers });
  }
  headers.set("Content-Length", String(range.length));
  headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(object.body, { status: 206, headers });
}

function resolveRange(range: R2Range | undefined, size: number): { offset: number; length: number } | undefined {
  if (!range) return undefined;
  // R2 trả đủ cả ba khóa, khóa không dùng là undefined, nên không xét bằng `in`.
  if ("suffix" in range && range.suffix !== undefined) {
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  const { offset = 0, length = size - offset } = range as { offset?: number; length?: number };
  return { offset, length };
}
