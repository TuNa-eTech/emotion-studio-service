import { expect, it } from "vitest";
import { share, summarize, type Call } from "../src/services/reports/finance.ts";
import type { ReportJob } from "@app-hub/contracts";
it("phân bổ hết phần dư trên số lớn, không vượt giá trị lô", () => {
  const amount = Number.MAX_SAFE_INTEGER;
  expect(share(999, amount, 0, amount - 1) + share(999, amount, amount - 1, 1)).toBe(9990000);
});
it("hai kỳ, lô chéo kỳ, xác nhận muộn và chi phí thiếu", () => {
  const lots = new Map<string, ReportJob["lots"]>();
  const calls: Call[] = Array.from({ length: 33 }, (_, i) => {
    const pro = i < 14 || (i >= 15 && i < 29);
    const before = pro ? i % 15 : i === 14 ? 0 : i - 28;
    const part = (price: number) => share(price, pro ? 14 : 5, before, 1);
    lots.set(String(i), [
      {
        lotId: "l",
        source: pro ? "pro" : "topup",
        orderId: "o",
        amount: pro ? 14 : 5,
        held: 1,
        reversed: 0,
        charged: 1,
        adjusted: 0,
        revenue: part(pro ? 999 : 500),
        feeEstimated: false,
        fee: part(pro ? 115 : 83),
      },
    ]);
    return {
      jobId: String(i),
      ledgerCredits: 1,
      createdAt: i,
      actualMicros: null,
      estimatedMicros: 340000,
      closedAt: 1,
      budgetMicros: 400000,
    } as Call;
  });
  const profit = (rows: Call[]) => summarize(rows, lots, new Map()).totals.profit;
  expect(profit(calls.slice(0, 15))).toBe(4574000);
  expect(profit(calls.slice(15))).toBe(6056000);
  expect(profit(calls)).toBe(10630000);
  for (const c of calls.slice(0, 3)) c.actualMicros = 380000;
  expect(profit(calls.slice(0, 15))).toBe(4454000);
  const trial = { ...calls[0]!, jobId: "trial", ledgerCredits: 0, actualMicros: null };
  expect(profit([trial])).toBe(-340000);
  expect(profit([{ ...trial, estimatedMicros: null }])).toBeNull();
  expect(profit([{ ...trial, actualMicros: 0 }])).toBe(0);
});
