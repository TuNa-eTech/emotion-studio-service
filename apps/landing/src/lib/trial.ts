import { AiAccess, AiKind, CreditBalance, type AiQuota } from "@app-hub/contracts";
import { z } from "zod";

// API có thể thêm loại hạn mức trước khi trang tĩnh được cập nhật.
export const profileBalance = CreditBalance.pick({ balance: true });
export const profileAccess = AiAccess.extend({
  quotas: z.preprocess(
    (rows) => Array.isArray(rows)
      ? rows.filter((row) => typeof row?.kind !== "string" || AiKind.safeParse(row.kind).success)
      : rows,
    AiAccess.shape.quotas,
  ),
});

const labels = { image: "images", video: "videos", audio: "audio requests", chat: "messages" };

export function trialRows(quotas: AiQuota[]) {
  return quotas
    .filter((q) => q.kind !== "chat" || q.limit > 0)
    .map((q) => ({ ...q, label: labels[q.kind], left: Math.max(0, q.limit - q.used - q.held) }));
}
