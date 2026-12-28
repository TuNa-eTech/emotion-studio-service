import { z } from "zod";
import { AgentFeature, AgentUsage, AgentFailure } from "./agent.ts";
import { Id, Timestamp } from "./common.ts";
import { AgentModelSettings, PriceFormula } from "./studio.ts";
import { AdjustAiJob } from "./ai.ts";

const count = z.int().nonnegative();
export const AgentProbe = z.strictObject({ requestKey: Id, model: AgentModelSettings, dailyMicros: count });
export type AgentProbe = z.infer<typeof AgentProbe>;
export const ProbeCheck = AgentUsage.extend({
  name: z.string(),
  status: z.enum(["passed", "warning", "failed", "skipped"]),
  note: z.string(),
  ms: count,
  firstMs: count.nullable(),
  costMicros: count,
  calls: count,
});
export type ProbeCheck = z.infer<typeof ProbeCheck>;
export const AgentPreview = z.strictObject({ price: AgentModelSettings.shape.price, formula: PriceFormula.nullable() });
export const AgentEstimate = z.object({
  reservedMicros: count,
  costMicros: count,
  credits: count,
  trialMessages: count,
});
export const TurnFilter = z.object({
  person: z.string().trim().max(256).optional(),
  model: z.string().max(200).optional(),
  feature: AgentFeature.optional(),
  state: z.enum(["open", "closing", "settled"]).optional(),
  estimated: z.enum(["yes", "no"]).optional(),
  page: z.coerce.number().int().positive().max(1000000).default(1),
});
export type TurnFilter = z.infer<typeof TurnFilter>;
const call = AgentUsage.extend({
  ordinal: count,
  status: z.enum(["running", "failed", "done"]),
  billed: z.boolean(),
  costMicros: count,
  httpStatus: z.int().min(100).max(599).nullable(),
  failure: AgentFailure.shape.code.nullable(),
  durationMs: count,
  providerRequestId: z.string().nullable(),
});
export const TurnRow = AgentUsage.extend({
  id: Id,
  email: z.string(),
  feature: AgentFeature,
  model: z.string(),
  name: z.string(),
  createdAt: Timestamp,
  state: z.enum(["open", "closing", "settled"]),
  outcome: z.enum(["completed", "stopped", "failed"]).nullable(),
  costMicros: count,
  heldCredits: count,
  chargedCredits: count.nullable(),
  adjustedCredits: count,
  calls: z.array(call),
});
export type TurnRow = z.infer<typeof TurnRow>;
export const TurnPage = z.object({ items: z.array(TurnRow), more: z.boolean() });
export const TurnAdjustment = AdjustAiJob.extend({ target: z.literal("agent") });
export const TurnReceipt = z.object({ id: Id, adjustedCredits: count });

/** Cùng một mã của nhà cung cấp cần cùng hướng xử lý ở lần thử và tin nhắn thật. */
export function providerStatusNote(status: number) {
  if (status === 401) return "Khóa API không hợp lệ. Kiểm tra hoặc thay khóa trong Kết nối.";
  if (status === 402 || status === 403) return "Kiểm tra số dư và quyền dùng model trong tài khoản nhà cung cấp.";
  if (status === 404) return "Không tìm thấy model. Kiểm tra tên model và địa chỉ trong Kết nối.";
  if (status === 429) return "Nhà cung cấp đang bận. Đợi một lúc rồi thử lại.";
  if (status >= 500) return "Nhà cung cấp gặp lỗi. Hãy thử lại sau.";
  if (status >= 400) return "Nhà cung cấp từ chối yêu cầu. Kiểm tra các mục trong Nâng cao.";
  if (status >= 300) return "Địa chỉ đang chuyển hướng. Nhập địa chỉ đích trong Kết nối.";
  return "";
}
