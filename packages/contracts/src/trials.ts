import { z } from "zod";
import { AiRequest, Reason } from "./ai.ts";
import { Id } from "./common.ts";
import { ModelMapping } from "./mapping.ts";
import { ModelName } from "./studio.ts";

/** Ảnh mẫu để thử sửa ảnh, tính theo byte trước khi mã hóa. */
export const TRIAL_IMAGE_BYTES = 4 * 1024 * 1024;
const Target = { providerAccountId: Id, model: ModelName, mapping: ModelMapping.optional() };

/** Gọi thật một lần và có thể tính phí. Không trừ credit của ai. */
export const RunTrial = z.strictObject({
  ...Target,
  request: AiRequest,
  /** Base64, chỉ dùng khi sửa ảnh. */
  image: z
    .base64()
    .max(Math.ceil(TRIAL_IMAGE_BYTES / 3) * 4)
    .optional(),
  reason: Reason,
});
export type RunTrial = z.infer<typeof RunTrial>;
/** Tra video đã gửi. Không gửi lệnh tạo mới. */
export const CheckTrial = z.strictObject({
  ...Target,
  request: AiRequest,
  externalId: z.string().regex(/^[A-Za-z0-9_-]{1,180}$/),
});
export type CheckTrial = z.infer<typeof CheckTrial>;

export const TrialFile = z.object({
  index: z.int().nonnegative(),
  mimeType: z.string(),
  sizeBytes: z.int(),
  width: z.int(),
  height: z.int(),
  durationMs: z.int().nullable(),
});
export type TrialFile = z.infer<typeof TrialFile>;
export const TrialResult = z.object({
  id: Id,
  /** `passed`: tệp đạt đúng phép kiểm tra dùng cho người dùng thật. */
  status: z.enum(["passed", "waiting", "failed"]),
  externalId: z.string().nullable(),
  files: z.array(TrialFile),
  problem: z.string().nullable(),
  httpStatus: z.int().nullable(),
  /** Phản hồi đã cắt ngắn và che khóa, để biết nhà cung cấp trả về dạng gì. */
  response: z.string().nullable(),
});
export type TrialResult = z.infer<typeof TrialResult>;
