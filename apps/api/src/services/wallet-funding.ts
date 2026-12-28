import type { AiKind } from "@app-hub/contracts";
import type { Wallet } from "./studio-access.ts";

/** Chỉ giữ lượt khi thực sự dùng quà Trial. Hết lượt của loại này thì chỉ còn phần cấp tay. */
export function funding(w: Wallet, kind: AiKind) {
  const quota = w.access.quotas.find((q) => q.kind === kind);
  const trial =
    w.access.plan === "trial" &&
    w.trialEnabled &&
    w.access.periodCredits > 0 &&
    !!quota &&
    quota.held + quota.used < quota.limit;
  const manualOnly = w.access.plan !== "pro" && !trial;
  return {
    trial,
    quota,
    manualOnly,
    lots: manualOnly ? w.manual : w.eligible,
    available: manualOnly ? Math.min(w.access.manualCredits, w.access.availableCredits) : w.access.availableCredits,
  };
}
