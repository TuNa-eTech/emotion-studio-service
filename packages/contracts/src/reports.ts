import { z } from "zod";

const key = z.string().trim().min(1).max(256);
const n = z.number().int();
const money = n.nonnegative();
const dimensions = {
  userId: key,
  provider: key,
  providerAccountId: key,
  model: key,
  quality: key,
  kind: key,
};
export const ReportFilter = z
  .object({
    ...dimensions,
    source: z.enum(["trial", "manual", "pro", "topup"]),
    jobId: key,
    missing: z.boolean(),
  })
  .partial()
  .extend({
    from: z.iso.date(),
    to: z.iso.date(),
    observeThrough: z.iso.date().optional(),
    page: n.min(1).max(10000000).optional(),
  })
  .strict()
  .refine((v) => v.from <= v.to, "Ngày kết thúc phải sau ngày bắt đầu")
  .refine((v) => !v.observeThrough || v.observeThrough >= v.to, "Ngày chốt không được trước ngày kết thúc");
export type ReportFilter = z.infer<typeof ReportFilter>;

export const ReportRule = z
  .object({
    scope: z.enum(["app", "userId", "provider", "providerAccountId", "model"]),
    target: z.string().trim().max(256),
    cycle: z.enum(["day", "month"]),
    limitMicros: money.positive(),
    enabled: z.boolean(),
  })
  .strict()
  .refine((v) => (v.scope === "app") === !v.target, "Kiểm tra phạm vi cảnh báo");
export type ReportRule = z.infer<typeof ReportRule>;
const spend = {
  confirmed: money,
  estimated: money,
  pending: money,
  missing: money,
};
const alert = ReportRule.extend({
  ...spend,
  period: key,
  reason: z.enum(["missing", "limit"]),
  active: z.boolean(),
});
const change = z.object({
  actor: key,
  at: n,
  previous: money.nullable(),
  actualMicros: money,
  reason: key,
  reference: key,
});
const lot = z.object({
  lotId: key,
  source: key,
  orderId: key.nullable(),
  amount: money,
  reversed: money,
  held: money,
  charged: money.nullable(),
  adjusted: money,
  revenue: money.nullable(),
  fee: money.nullable(),
  feeEstimated: z.boolean(),
});
export const ReportJob = z.object({
  ...dimensions,
  jobId: key,
  createdAt: n,
  status: key,
  externalId: key.nullable(),
  submittedAt: n.nullable(),
  closedAt: n.nullable(),
  verifiedAt: n.nullable(),
  unit: key.nullable(),
  units: money.nullable(),
  costSource: key.nullable(),
  budgetMicros: money.nullable(),
  estimatedMicros: money.nullable(),
  actualMicros: money.nullable(),
  lots: lot.array(),
  changes: change.array(),
  ...spend,
  revenue: money.nullable(),
  fee: money.nullable(),
  profit: n.nullable(),
  credits: money,
  heldCredits: money,
  returnedCredits: money,
});
export type ReportJob = z.infer<typeof ReportJob>;
const order = z.object({
  orderId: key,
  userId: key.nullable(),
  kind: key,
  paidAt: n,
  gross: money,
  refund: money,
  fee: money.nullable(),
  linked: z.boolean(),
  reversed: money,
  unrecovered: money,
  allocated: money,
  residual: money,
  allocatedFee: money.nullable(),
  expiredFee: money.nullable(),
  feeResidue: money.nullable(),
  unused: money,
  expired: money,
  unusedFee: money.nullable(),
  feeChanges: z.array(z.object({ observedAt: n, fee: money })),
  feeEstimated: z.boolean(),
});
export type ReportOrder = z.infer<typeof order>;
const totals = z.object({
  ...spend,
  count: money,
  succeeded: money,
  failed: money,
  underReview: money,
  heldCredits: money,
  returnedCredits: money,
  submitted: money,
  unknownRevenue: money,
  revenue: money,
  fee: money,
  unknownFees: money,
  estimatedFees: money,
  profit: n.nullable(),
  credits: money,
  verified: money,
  provisional: money,
  running: money,
});
const group = z.object({ key, totals });
const rate = z.object({ numerator: money, denominator: money, ratio: z.number().min(0).max(1).nullable() });
const service = z.object({
  segment: z.enum(["paid", "trial", "manual", "simulated", "unknown"]),
  jobs: money,
  success: rate,
  refund: rate,
  needsReview: money,
  samples: money,
  p50Ms: money.nullable(),
  p95Ms: money.nullable(),
});
const kpis = z.object({
  environment: z.enum(["production", "sandbox"]),
  currency: z.literal("USD"),
  cutoffExclusive: n,
  conversion: rate,
  activation: rate,
  incomplete: money,
  missingPeriod: money,
  shortageTopup: rate,
  paidTopupUsers: money,
  renewal: rate,
  due: money,
  canceled: money,
  paymentIssues: money,
  pending: money,
  services: service.array(),
});
export const FinancialReport = z.object({
  mediaTotals: totals,
  agent: z.object({
    messages: z.number(),
    people: z.number(),
    calls: z.number(),
    medianCalls: z.number(),
    credits: z.number(),
    costMicros: z.number(),
    failedShare: z.number(),
    estimatedShare: z.number(),
    tests: z.number(),
    testCostMicros: z.number(),
    issues: z.number(),
  }),
  kpis,
  jobs: ReportJob.array(),
  orders: order.array(),
  rules: ReportRule.array(),
  alerts: alert.array(),
  totals,
  pageTotals: totals,
  groups: z.object({ userId: group.array(), model: group.array(), provider: group.array() }),
  cash: z.object({
    count: money,
    net: n,
    unlinked: money,
    unattributed: money,
    allocated: money,
    residual: money,
    allocatedFee: money,
    expiredFee: money,
    feeResidue: money,
    afterCost: n.nullable(),
    unusedFee: money,
    fee: money,
    unknownFees: money,
    estimatedFees: money,
    refund: money,
    unused: money,
    expired: money,
  }),
  adoption: z.object({
    trial: money,
    manual: money,
    firstPro: money,
    renewals: money,
    topups: money,
    firstSuccess: money,
    failed: money,
    denied: money,
    deniedUsers: money,
  }),
});
export type FinancialReport = z.infer<typeof FinancialReport>;
const line = z
  .object({
    provider: key,
    providerAccountId: key,
    externalId: key,
    jobId: key,
    actualMicros: money,
    reference: key,
  })
  .strict();
export const CostImport = z
  .object({ lines: line.array().min(1).max(50), reason: key })
  .strict()
  .refine((v) => new Set(v.lines.map((l) => l.jobId)).size === v.lines.length, "Mỗi tác vụ chỉ được nhập một lần");
export type CostImport = z.infer<typeof CostImport>;
export const CostPreview = z.object({
  revision: key,
  rows: z.array(
    line.extend({
      version: n.nullable(),
      previous: money.nullable(),
      state: z.enum(["matched", "duplicate", "unmatched", "conflict"]),
    }),
  ),
});
export const CostApply = CostImport.safeExtend({ revision: key });
export const ReportResult = z.object({ count: money });
export const ReportCsv = z.object({ csv: z.string() });
