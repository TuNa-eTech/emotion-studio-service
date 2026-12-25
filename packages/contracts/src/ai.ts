import { z } from "zod";
import { User } from "./accounts.ts";
import { Id, Timestamp } from "./common.ts";

const Text = z.string().trim().min(1).max(32_000);
const Voice = z.string().min(1).max(200);

/** Tên và giới hạn khớp với `Task` trong crate ai-core của app desktop. */
export const AiRequest = z
  .discriminatedUnion("capability", [
    z.object({ capability: z.literal("speech.generate.v1"), input: z.object({ text: Text, voice: Voice }) }),
    z.object({
      capability: z.literal("dialogue.generate.v1"),
      input: z.object({
        turns: z
          .array(z.object({ voice: Voice, text: z.string().trim().min(1).max(8000) }))
          .min(1)
          .max(100)
          .refine((turns) => turns.reduce((sum, turn) => sum + turn.text.length, 0) <= 32_000, "Hội thoại quá dài"),
      }),
    }),
    z.object({
      capability: z.literal("sound.generate.v1"),
      input: z.object({ text: Text, durationMs: z.number().int().min(500).max(30_000) }),
    }),
    z.object({
      capability: z.literal("music.generate.v1"),
      input: z.object({ text: Text, durationMs: z.number().int().min(3000).max(600_000) }),
    }),
  ])
  .meta({ id: "AiRequest" });
export type AiRequest = z.infer<typeof AiRequest>;
export type AiCapability = AiRequest["capability"];

export const CreateAiJob = z
  .object({
    /** App tạo một mã cho mỗi yêu cầu và giữ nguyên khi gửi lại, để không bị trừ credit hai lần. */
    requestKey: z.uuid(),
    request: AiRequest,
  })
  .meta({ id: "CreateAiJob" });
export type CreateAiJob = z.infer<typeof CreateAiJob>;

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
    createdAt: Timestamp,
    finishedAt: Timestamp.nullable(),
  })
  .meta({ id: "AiJob" });
export type AiJob = z.infer<typeof AiJob>;

/** Thêm chi tiết để đối chiếu với nhà cung cấp. Không trả cho người dùng app. */
export const AdminAiJob = AiJob.extend({
  user: User,
  provider: z.string(),
  providerRequestId: z.string().nullable(),
  error: z.string().nullable(),
}).meta({ id: "AdminAiJob" });
export type AdminAiJob = z.infer<typeof AdminAiJob>;

/** Kết luận của nhân sự cho job `needs_review`: thu đủ số credit đã giữ, hoặc trả lại hết. */
export const ResolveAiJob = z.object({ outcome: z.enum(["charge", "refund"]) }).meta({ id: "ResolveAiJob" });
export type ResolveAiJob = z.infer<typeof ResolveAiJob>;
