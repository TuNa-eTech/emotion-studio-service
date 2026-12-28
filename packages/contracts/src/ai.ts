import { z } from "zod";
import { User } from "./accounts.ts";
import { Id, Timestamp } from "./common.ts";

const Text = z.string().trim().min(1).max(32_000);
const Voice = z.string().min(1).max(200);

/** Tên và giới hạn khớp với `Task` trong crate ai-core của app desktop. */
export const AudioRequest = z
  .discriminatedUnion("capability", [
    z.strictObject({
      capability: z.literal("speech.generate.v1"),
      input: z.strictObject({ text: Text, voice: Voice }),
    }),
    z.strictObject({
      capability: z.literal("dialogue.generate.v1"),
      input: z.strictObject({
        turns: z
          .array(z.strictObject({ voice: Voice, text: z.string().trim().min(1).max(8000) }))
          .min(1)
          .max(100)
          .refine((turns) => turns.reduce((sum, turn) => sum + turn.text.length, 0) <= 32_000, "Hội thoại quá dài"),
      }),
    }),
    z.strictObject({
      capability: z.literal("sound.generate.v1"),
      input: z.strictObject({ text: Text, durationMs: z.number().int().min(500).max(30_000) }),
    }),
    z.strictObject({
      capability: z.literal("music.generate.v1"),
      input: z.strictObject({ text: Text, durationMs: z.number().int().min(3000).max(600_000) }),
    }),
  ])
  .meta({ id: "AudioRequest" });
export type AudioRequest = z.infer<typeof AudioRequest>;

export const GenerationCapability = z.enum([
  "image.generate.v1",
  "image.edit.v1",
  "video.generate.v1",
  "video.edit.v1",
  "video.extend.v1",
]);
export type GenerationCapability = z.infer<typeof GenerationCapability>;
export const AiAssetRole = z.enum(["reference", "first", "last", "source", "video_reference"]);
export type AiAssetRole = z.infer<typeof AiAssetRole>;
export const AiAssetRef = z.strictObject({ assetId: Id, role: AiAssetRole });
export const Quality = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\d ._-]+$/u);
export const AspectRatio = z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/);
export const Resolution = z.string().regex(/^[a-zA-Z0-9_-]{1,24}$/);
export const ManagedRequest = z
  .strictObject({
    capability: GenerationCapability,
    input: z.strictObject({
      prompt: z.string().trim().min(1).max(16000),
      quality: Quality.optional(),
      aspectRatio: AspectRatio.optional(),
      resolution: Resolution.optional(),
      durationMs: z.int().positive().max(600_000).optional(),
      count: z.int().positive().max(16).optional(),
      assets: z.array(AiAssetRef).max(16).optional(),
      includeAudio: z.boolean().optional(),
    }),
  })
  .meta({ id: "ManagedRequest" });
export type ManagedRequest = z.infer<typeof ManagedRequest>;
export const AiRequest = z.union([ManagedRequest, AudioRequest]).meta({ id: "AiRequest" });
export type AiRequest = z.infer<typeof AiRequest>;
export type AiCapability = AiRequest["capability"];
export const isVisual = (request: AiRequest): request is ManagedRequest => "prompt" in request.input;

export const CreateAiJob = z
  .strictObject({
    requestKey: Id,
    quoteId: Id.optional(),
    request: AiRequest,
  })
  .refine((job) => !isVisual(job.request) || !!job.quoteId, "Thiếu mã báo giá")
  .meta({ id: "CreateAiJob" });
export type CreateAiJob = z.infer<typeof CreateAiJob>;

export const AiKind = z.enum(["image", "video", "audio", "chat"]);
export type AiKind = z.infer<typeof AiKind>;
export const AiJobOutput = z.object({
  index: z.int().nonnegative(),
  mimeType: z.string(),
  resultUrl: z.url(),
  kind: AiKind.exclude(["chat"]),
  extensionMode: z.enum(["full", "tail"]).optional(),
  width: z.int().nullable().optional(),
  height: z.int().nullable().optional(),
  durationMs: z.int().nullable().optional(),
  sourceDurationMs: z.int().nullable().optional(),
  hasAudio: z.boolean().optional(),
  expiresAt: Timestamp.optional(),
});
export type AiJobOutput = z.infer<typeof AiJobOutput>;

/**
 * `needs_review`: đã gửi cho nhà cung cấp nhưng không rõ kết quả. Credit vẫn bị giữ và
 * hệ thống không tự gửi lại, vì nhà cung cấp có thể đã tính tiền. Nhân sự xử lý trong CMS.
 */
export const AiJobStatus = z.enum(["queued", "running", "succeeded", "failed", "needs_review"]);
export type AiJobStatus = z.infer<typeof AiJobStatus>;

export const AiJob = z
  .object({
    id: Id,
    status: AiJobStatus,
    capability: z.string(),
    heldCredits: z.number().int(),
    /** null khi job chưa kết thúc. */
    chargedCredits: z.number().int().nullable(),
    /** Chỉ có khi `succeeded`. Cần gửi kèm token như các API khác. */
    resultUrl: z.url().nullable(),
    outputs: z.array(AiJobOutput).optional(),
    quality: Quality.optional(),
    refundPercent: z.int().min(0).max(100).optional(),
    refundedCredits: z.int().nonnegative().optional(),
    createdAt: Timestamp,
    finishedAt: Timestamp.nullable(),
  })
  .meta({ id: "AiJob" });
export type AiJob = z.infer<typeof AiJob>;

/** Thêm chi tiết để đối chiếu với nhà cung cấp. Không trả cho người dùng app. */
export const AdminAiJob = AiJob.extend({
  canRecheck: z.boolean().optional(),
  user: User,
  provider: z.string(),
  providerAccountId: Id.optional(),
  model: z.string().optional(),
  version: Id.optional(),
  providerRequestId: z.string().nullable(),
  error: z.string().nullable(),
}).meta({ id: "AdminAiJob" });
export type AdminAiJob = z.infer<typeof AdminAiJob>;

/** Tác vụ qua CMS chỉ nhận kết luận có bằng chứng, máy chủ tính số hoàn. */
export const Reason = z.string().trim().min(1).max(500);
export const ResolveAiJob = z
  .union([
    z.strictObject({ outcome: z.enum(["charge", "refund"]) }),
    z.strictObject({ outcome: z.enum(["unbilled", "billed_failure"]), reason: Reason }),
  ])
  .meta({ id: "ResolveAiJob" });
export type ResolveAiJob = z.infer<typeof ResolveAiJob>;
export const AdjustAiJob = z.strictObject({ requestKey: Id, amount: z.int().positive(), reason: Reason });
export type AdjustAiJob = z.infer<typeof AdjustAiJob>;

export const RecheckAiJob = z.strictObject({ reason: Reason });
