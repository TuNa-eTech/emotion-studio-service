import { z } from "zod";
import { Id } from "./common.ts";

/** R2 yêu cầu mọi phần bằng nhau, trừ phần cuối; tối thiểu 5 MiB, tối đa 10.000 phần. */
export const UPLOAD_PART_SIZE = 16 * 1024 * 1024;
export const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024;

export const StoredFile = z
  .object({
    id: Id,
    filename: z.string(),
    contentType: z.string(),
    size: z.number().int(),
    sha256: z.string(),
    url: z.url(),
  })
  .meta({ id: "StoredFile" });
export type StoredFile = z.infer<typeof StoredFile>;

export const CreateUpload = z
  .object({
    filename: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^/\\\p{Cc}]+$/u, "Tên file không hợp lệ"),
    contentType: z.string().min(1).max(100),
    size: z.number().int().positive().max(MAX_FILE_SIZE),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .meta({ id: "CreateUpload" });
export type CreateUpload = z.infer<typeof CreateUpload>;

export const Upload = z.object({ fileId: Id, partSize: z.number().int() }).meta({ id: "Upload" });
export type Upload = z.infer<typeof Upload>;

export const UploadedPart = z
  .object({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1) })
  .meta({ id: "UploadedPart" });
export type UploadedPart = z.infer<typeof UploadedPart>;

export const CompleteUpload = z
  .object({ parts: z.array(UploadedPart).min(1).max(10_000) })
  .meta({ id: "CompleteUpload" });
export type CompleteUpload = z.infer<typeof CompleteUpload>;
