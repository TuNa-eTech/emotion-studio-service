import type { FinancialReport, ReportJob } from "@app-hub/contracts";

// Hiệu hai mốc tích lũy giữ phần dư ngay cả khi lọc riêng từng tháng.
export function share(cents: number, amount: number, before: number, credits: number) {
  const value = (end: number) => (BigInt(cents) * 10000n * BigInt(end)) / BigInt(amount);
  return Number(value(before + credits) - value(before));
}
export type Call = Omit<
  ReportJob,
  "changes" | "lots" | "revenue" | "profit" | "fee" | "credits" | "confirmed" | "estimated" | "pending" | "missing"
> & { ledgerCredits: number };
export function summarize(
  calls: Call[],
  lots: Map<string, ReportJob["lots"]>,
  changes: Map<string, ReportJob["changes"]>,
  missingOnly = false,
) {
  const jobs: ReportJob[] = [];
  for (const call of calls) {
    const { actualMicros, estimatedMicros, jobId } = call;
    const running = call.closedAt === null && call.budgetMicros !== null && actualMicros === null;
    const estimated = !running && actualMicros === null && estimatedMicros !== null;
    const missing = !running && actualMicros === null && estimatedMicros === null ? 1 : 0;
    if (missingOnly && !missing) continue;
    const allocations = lots.get(jobId) ?? [];
    let revenue: number | null = 0,
      fee: number | null = 0,
      credits = 0;
    for (const a of allocations) {
      credits += (a.charged ?? 0) - a.adjusted;
      revenue = revenue === null || a.revenue === null ? null : revenue + a.revenue;
      fee = fee === null || a.fee === null ? null : fee + a.fee;
    }
    // Nếu sổ thu không khớp lô, giữ số credit đã thu và để trống giá trị chưa xác minh.
    if (call.ledgerCredits !== credits) {
      credits = call.ledgerCredits;
      revenue = null;
      fee = null;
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
      profit:
        revenue === null || missing || running || fee === null
          ? null
          : revenue - fee - (actualMicros ?? estimatedMicros ?? 0),
    };
    jobs.push(job);
  }
  const group = (dimension: "userId" | "model" | "provider") => {
    const rows = new Map<string, ReportJob[]>();
    for (const job of jobs) {
      const key = job[dimension];
      const bucket = rows.get(key) ?? [];
      bucket.push(job);
      rows.set(key, bucket);
    }
    return Array.from(rows, ([key, items]) => ({ key, totals: aggregate(items) })).sort(
      (a, b) => b.totals.count - a.totals.count || a.key.localeCompare(b.key),
    );
  };
  return {
    jobs,
    totals: aggregate(jobs),
    groups: { userId: group("userId"), model: group("model"), provider: group("provider") },
  };
}

export function aggregate(jobs: ReportJob[]) {
  const totals: FinancialReport["totals"] = {
    count: 0,
    succeeded: 0,
    failed: 0,
    underReview: 0,
    heldCredits: 0,
    returnedCredits: 0,
    submitted: 0,
    unknownRevenue: 0,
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

  for (const job of jobs) {
    const submitted = job.submittedAt !== null && job.costSource !== "unsubmitted";
    totals.count++;
    totals.succeeded += Number(job.status === "succeeded");
    totals.failed += Number(job.status === "failed");
    totals.underReview += Number(job.status === "needs_review");
    totals.submitted += Number(submitted);
    totals.verified += Number(submitted && job.actualMicros !== null);
    totals.estimatedFees += Number(job.lots.some((l) => l.feeEstimated));
    totals.provisional += Number(job.closedAt !== null && job.actualMicros === null && job.estimatedMicros !== null);
    totals.running += Number(job.closedAt === null && job.budgetMicros !== null && job.actualMicros === null);
    totals.unknownFees += Number(job.fee === null);
    totals.unknownRevenue += Number(job.revenue === null);
    totals.fee += job.fee ?? job.lots.reduce((sum, l) => sum + (l.fee ?? 0), 0);
    totals.revenue += job.revenue ?? job.lots.reduce((sum, l) => sum + (l.revenue ?? 0), 0);
    for (const k of [
      "credits",
      "heldCredits",
      "returnedCredits",
      "estimated",
      "confirmed",
      "pending",
      "missing",
    ] as const)
      totals[k] += job[k];
  }
  if (!totals.missing && !totals.unknownFees && !totals.unknownRevenue && !totals.running)
    totals.profit = totals.revenue - totals.fee - totals.confirmed - totals.estimated;
  return totals;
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
      "Đang giữ",
      "Đã trả",
      "Đã gửi",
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
      j.heldCredits,
      j.returnedCredits,
      j.submittedAt !== null && j.costSource !== "unsubmitted" ? 1 : 0,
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
      "Đã dùng µUSD",
      "Chưa định giá µUSD",
      "Phí đã dùng µUSD",
      "Phí chưa dùng µUSD",
      "Phí hết hạn µUSD",
      "Phí còn ở đơn µUSD",
      "Đã thu hồi",
      "Chưa thu hồi được",
      "Có lô",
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
      o.allocated,
      o.residual,
      o.allocatedFee,
      o.unusedFee,
      o.expiredFee,
      o.feeResidue,
      o.reversed,
      o.unrecovered,
      o.linked ? 1 : 0,
    ]),
    [],
    [
      "Nhóm",
      "Giá trị",
      "Tác vụ",
      "Thành công",
      "Lỗi",
      "Chờ kiểm tra",
      "Thực thu",
      "Đang giữ",
      "Đã trả",
      "Vốn xác nhận µUSD",
      "Ước tính µUSD",
      "Lượt thiếu vốn",
      "Lượt thiếu doanh thu",
      "Lãi µUSD",
      "Đã xác minh",
      "Đã gửi",
    ],
    ...Object.entries(report.groups).flatMap(([dimension, rows]) =>
      rows.map(({ key, totals: t }) => [
        dimension,
        key,
        t.count,
        t.succeeded,
        t.failed,
        t.underReview,
        t.credits,
        t.heldCredits,
        t.returnedCredits,
        t.confirmed,
        t.estimated,
        t.missing,
        t.unknownRevenue,
        t.profit,
        t.verified,
        t.submitted,
      ]),
    ),
    [],
    [
      "Tin nhắn Emotion",
      "Người dùng",
      "Lần gọi",
      "Trung vị lần gọi",
      "Credit",
      "Chi phí µUSD",
      "Tỷ lệ lỗi",
      "Tỷ lệ ước tính",
      "Lượt chạy thử",
      "Chi phí chạy thử µUSD",
      "Sai lệch",
    ],
    [
      report.agent.messages,
      report.agent.people,
      report.agent.calls,
      report.agent.medianCalls,
      report.agent.credits,
      report.agent.costMicros,
      report.agent.failedShare,
      report.agent.estimatedShare,
      report.agent.tests,
      report.agent.testCostMicros,
      report.agent.issues,
    ],
  ]
    .map((row) => row.map(escape).join(","))
    .join("\r\n");
}
