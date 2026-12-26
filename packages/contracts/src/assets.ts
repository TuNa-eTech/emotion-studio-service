import { z } from "zod";
import { Id, Timestamp } from "./common.ts";

export const AI_PART_BYTES = 5 * 1024 * 1024;
export const AI_IMAGE_BYTES = 8 * 1024 * 1024;
export const AI_VIDEO_BYTES = 64 * 1024 * 1024;

export const AssetMime = z.enum(["image/png", "image/jpeg", "video/mp4"]);
export const StartAiUpload = z
  .strictObject({
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(180)
      .regex(/^[^/\\:?#%\p{Cc}]+$/u, "Chỉ gửi tên tệp"),
    mimeType: AssetMime,
    sizeBytes: z.int().positive().max(AI_VIDEO_BYTES),
  })
  .refine((input) => {
    const ext = { "image/jpeg": /\.jpe?g$/i, "image/png": /\.png$/i, "video/mp4": /\.mp4$/i };
    return (
      ext[input.mimeType].test(input.fileName) && (input.mimeType === "video/mp4" || input.sizeBytes <= AI_IMAGE_BYTES)
    );
  }, "Tên, loại hoặc kích thước tệp không hợp lệ")
  .meta({ id: "StartAiUpload" });
export type StartAiUpload = z.infer<typeof StartAiUpload>;

export const AiUpload = z
  .object({
    id: Id,
    partSize: z.int().positive(),
    expiresAt: Timestamp,
  })
  .meta({ id: "AiUpload" });
export const AiUploadPart = z.object({ part: z.int().positive() });
export const AiAsset = z
  .object({
    assetId: Id,
    mimeType: AssetMime,
    sizeBytes: z.int().positive(),
    expiresAt: Timestamp,
    width: z.int().positive(),
    height: z.int().positive(),
    durationMs: z.int().positive().nullable(),
    codec: z.enum(["png", "jpeg", "h264"]),
    hasAudio: z.boolean(),
  })
  .meta({ id: "AiAsset" });
export type AiAsset = z.infer<typeof AiAsset>;

export const MediaSafety = z
  .strictObject({
    revision: z.int().nonnegative(),
    paused: z.boolean(),
    dailyMicros: z.int().nonnegative().max(1_000_000_000_000),
    unknownCostLimitMicros: z.int().positive().max(1_000_000_000_000).nullable(),
    maxConcurrent: z.int().positive().max(1000),
    maxPerMinute: z.int().positive().max(1000),
  })
  .meta({ id: "MediaSafety" });
export type MediaSafety = z.infer<typeof MediaSafety>;
export const UpdateMediaSafety = MediaSafety.extend({
  reason: z.string().trim().min(3).max(500),
}).meta({ id: "UpdateMediaSafety" });
export type UpdateMediaSafety = z.infer<typeof UpdateMediaSafety>;
