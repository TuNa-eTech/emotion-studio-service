import type { FinancialReport, ReportJob } from "@app-hub/contracts";

// Hiệu hai mốc tích lũy giữ phần dư ngay cả khi lọc riêng từng tháng.
export function share(cents: number, amount: number, before: number, credits: number) {
  const value = (end: number) => (BigInt(cents) * 10000n * BigInt(end)) / BigInt(amount);
  return Number(value(before + credits) - value(before));
}
export type Call = Omit<
  ReportJob,
  "changes" | "lots" | "revenue" | "profit" | "fee" | "credits" | "confirmed" | "estimated" | "pending" | "missing"
>;
export function summarize(
  calls: Call[],
  lots: Map<string, ReportJob["lots"]>,
  changes: Map<string, ReportJob["changes"]>,
  missingOnly = false,
) {
  const totals: FinancialReport["totals"] = {
    count: 0,
    revenue: 0,
    fee: 0,
    unknownFees: 0,
    estimatedFees: 0,
    profit: null,
    credits: 0,
    verified: 0,
    provisional: 0,
    running: 0,
    confirmed: 0,
    estimated: 0,
    pending: 0,
    missing: 0,
  };
  const jobs: ReportJob[] = [];
  for (const call of calls) {
    const { actualMicros, estimatedMicros, jobId } = call;
    const running = call.closedAt === null && call.budgetMicros !== null && actualMicros === null;
    const estimated = !running && actualMicros === null && estimatedMicros !== null;
    const missing = !running && actualMicros === null && estimatedMicros === null ? 1 : 0;
    if (missingOnly && !missing) continue;
    const allocations = lots.get(jobId) ?? [];
    let revenue = 0,
      fee: number | null = 0,
      credits = 0;
    for (const a of allocations) {
      credits += (a.charged ?? 0) - a.adjusted;
      revenue += a.revenue;
      fee = fee === null || a.fee === null ? null : fee + a.fee;
    }
    const job: ReportJob = {
      ...call,
      lots: allocations,
      changes: changes.get(jobId) ?? [],
      credits,
      revenue,
      fee,
      missing,
      confirmed: actualMicros ?? 0,
      estimated: estimated ? estimatedMicros : 0,
      pending: running ? (call.budgetMicros ?? 0) : 0,
      profit: missing || running || fee === null ? null : revenue - fee - (actualMicros ?? estimatedMicros ?? 0),
    };
    jobs.push(job);
    totals.count++;
    totals.estimatedFees += Number(allocations.some((l) => l.feeEstimated));
    totals.verified += Number(actualMicros !== null);
    totals.provisional += Number(estimated);
    totals.running += Number(running);
    totals.unknownFees += Number(fee === null);
    totals.fee += fee ?? 0;
    for (const k of ["revenue", "credits", "estimated", "confirmed", "pending", "missing"] as const)
      totals[k] += job[k];
  }
  if (!totals.missing && !totals.unknownFees && !totals.running)
    totals.profit = totals.revenue - totals.fee - totals.confirmed - totals.estimated;
  return { jobs, totals };
}

export function csv(report: FinancialReport) {
  const escape = (v: unknown) => {
    const s = String(v ?? "");
    return (
      '"' +
      (typeof v === "string" && /^[\s\p{Cf}]*[=+@\-\t\r\n＝＋－＠]/u.test(s) ? "'" : "") +
      s.replaceAll('"', '""') +
      '"'
    );
  };
  return [
    [
      "Tác vụ",
      "Ngày UTC",
      "Người dùng",
      "Loại",
      "Mức",
      "Model",
      "Dịch vụ",
      "Tài khoản dịch vụ",
      "Mã ngoài",
      "Trạng thái",
      "Lô",
      "Credit",
      "Doanh thu µUSD",
      "Phí µUSD",
      "Thực µUSD",
      "Ước tính µUSD",
      "Đang chạy µUSD",
      "Thiếu",
      "Lãi µUSD",
      "Nguồn phí",
      "Nguồn giá vốn",
    ],
    ...report.jobs.map((j) => [
      j.jobId,
      new Date(j.createdAt).toISOString(),
      j.userId,
      j.kind,
      j.quality,
      j.model,
      j.provider,
      j.providerAccountId,
      j.externalId,
      j.status,
      j.lots.map((l) => l.source + "/" + l.lotId).join(" "),
      j.credits,
      j.revenue,
      j.fee,
      j.actualMicros,
      j.actualMicros === null && j.closedAt !== null ? j.estimatedMicros : null,
      j.pending,
      j.missing,
      j.profit,
      j.fee === null ? "Thiếu" : j.lots.some((a) => a.feeEstimated) ? "Ước tính" : "Đã biết",
      j.costSource,
    ]),
    [],
    [
      "Đơn",
      "Ngày UTC",
      "Người dùng",
      "Loại",
      "Giá µUSD",
      "Hoàn µUSD",
      "Phí µUSD",
      "Nguồn phí",
      "Chưa dùng µUSD",
      "Hết hạn µUSD",
    ],
    ...report.orders.map((o) => [
      o.orderId,
      new Date(o.paidAt).toISOString(),
      o.userId,
      o.kind,
      o.gross,
      o.refund,
      o.fee,
      o.fee === null ? "Thiếu" : o.feeEstimated ? "Ước tính" : "Đã biết",
      o.unused,
      o.expired,
    ]),
  ]
    .map((row) => row.map(escape).join(","))
    .join("\r\n");
}
