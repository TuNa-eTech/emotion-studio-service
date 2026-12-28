import type { FinancialReport, ReportJob } from "@app-hub/contracts";
import { aggregate } from "./finance.ts";
export type Spend = {
  jobId: string | null;
  status: string;
  billed: number;
  estimated: number;
  costMicros: number;
  pending: number;
};

/** Chỉ cộng phần tiền vào tổng chung để mẫu số đo chất lượng media không đổi. */
export function includeAgent(
  media: FinancialReport["totals"],
  turns: ReportJob[],
  spend: Spend[],
  issues: number,
  n: number[],
) {
  const totals = { ...media };
  const paid = aggregate(turns);
  for (const key of [
    "credits",
    "heldCredits",
    "returnedCredits",
    "revenue",
    "unknownRevenue",
    "fee",
    "unknownFees",
    "estimatedFees",
  ] as const)
    totals[key] += paid[key];
  let calls = 0;
  let failed = 0;
  let estimated = 0;
  let billed = 0;
  let tests = 0;
  let testCostMicros = 0;
  let costMicros = 0;
  for (const c of spend) {
    totals[c.estimated ? "estimated" : "confirmed"] += c.costMicros;
    totals.pending += c.pending;
    if (c.jobId === null) {
      tests++;
      testCostMicros += c.costMicros;
      continue;
    }
    calls++;
    costMicros += c.costMicros;
    failed += Number(c.status === "failed");
    billed += c.billed;
    if (c.billed) estimated += c.estimated;
  }
  const medianCalls = n.length ? (n[Math.floor(n.length / 2)]! + n[Math.floor((n.length - 1) / 2)]!) / 2 : 0;
  totals.profit =
    media.profit === null || paid.profit === null || totals.pending
      ? null
      : media.profit + paid.profit - costMicros - testCostMicros;
  return {
    totals,
    agent: {
      messages: turns.length,
      people: new Set(turns.map((t) => t.userId)).size,
      calls,
      medianCalls,
      credits: paid.credits,
      costMicros,
      failedShare: calls ? failed / calls : 0,
      estimatedShare: billed ? estimated / billed : 0,
      tests,
      testCostMicros,
      issues,
    },
  };
}
