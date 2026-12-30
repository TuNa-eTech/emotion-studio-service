import { z } from "zod";

const key = z.string().trim().min(1).max(320);
const n = z.int();
const amount = n.nullable();
export const InsightPlan = z.enum(["free", "trial", "pro", "unknown"]);
export const InsightFunding = z.enum(["trial", "gift", "manual", "pro", "topup", "uncharged", "unknown"]);
export const InsightFilter = z
  .strictObject({
    from: z.iso.date(),
    to: z.iso.date(),
    userId: key.optional(),
    search: key.optional(),
    plan: InsightPlan.optional(),
    funding: InsightFunding.optional(),
    channel: key.optional(),
    provider: key.optional(),
    providerAccountId: key.optional(),
    model: key.optional(),
    kind: key.optional(),
    status: key.optional(),
    page: z.int().positive().max(10000000).optional(),
    sort: z
      .enum(["profit", "cost", "freeCost", "subsidy", "revenue", "requests", "calls", "net"])
      .optional(),
    direction: z.enum(["asc", "desc"]).optional(),
  })
  .refine((q) => q.from <= q.to, "Ngày kết thúc phải sau ngày bắt đầu");
export type InsightFilter = z.infer<typeof InsightFilter>;

// Đơn vị tiền là phần triệu USD. null = chưa đủ dữ liệu, khác với số 0 có bằng chứng.
export const InsightTotals = z.object({
  requests: n,
  succeeded: n,
  failed: n,
  calls: n,
  chat: n,
  media: n,
  tokens: n,
  credits: n,
  returnedCredits: n,
  heldCredits: n,
  confirmed: n,
  estimated: n,
  running: n,
  pending: n,
  missing: n,
  cost: n,
  freeCost: n,
  subsidy: n,
  unchargedCost: n,
  revenue: n,
  fee: n,
  unknownRevenue: n,
  unknownFees: n,
  estimatedFees: n,
  profit: amount,
  orders: n,
  gross: n,
  refund: n,
  cashFee: n,
  incompleteOrders: n,
  estimatedOrders: n,
  net: amount,
  afterCost: amount,
});
export type InsightTotals = z.infer<typeof InsightTotals>;
export const InsightUser = z.object({
  userId: key,
  email: z.string(),
  plans: InsightPlan.array(),
  balance: amount,
  totals: InsightTotals,
});
export type InsightUser = z.infer<typeof InsightUser>;
export const InsightUsers = z.object({ total: n, items: InsightUser.array(), totals: InsightTotals });
export type InsightUsers = z.infer<typeof InsightUsers>;

const series = z.object({ day: z.iso.date(), totals: InsightTotals }).array();
const group = z.object({ key: z.string(), users: n, totals: InsightTotals });
export const InsightOverview = z.object({
  environment: z.string(),
  totals: InsightTotals,
  daily: series,
  users: n,
  active: n,
  buyers: n,
  internal: InsightTotals,
  unattributed: InsightTotals,
  plans: group.array(),
  funding: group.array(),
  channels: group.extend({ vnd: n, usdCents: n }).array(),
  providers: group.array(),
  accounts: group.array(),
  models: group.array(),
  kinds: group.array(),
});
export type InsightOverview = z.infer<typeof InsightOverview>;

const lot = z.object({
  lotId: key,
  funding: InsightFunding,
  channel: z.string().nullable(),
  credits: n,
  revenue: amount,
  fee: amount,
  cost: n,
});
const call = z.object({
  at: n,
  status: key,
  cost: n,
  estimated: z.boolean(),
  billed: z.boolean(),
  input: n,
  cached: n,
  output: n,
});
const job = z.object({
  jobId: key,
  createdAt: n,
  plan: InsightPlan,
  model: key,
  provider: key,
  kind: key,
  status: key,
  unit: z.string().nullable(),
  units: amount,
  totals: InsightTotals,
  lots: lot.array(),
  calls: call.array(),
});
const order = z.object({
  orderId: key,
  channel: key,
  kind: key,
  at: n,
  currency: z.enum(["USD", "VND"]),
  amountMinor: n,
  vndPerUsd: amount,
  gross: amount,
  fee: amount,
  refund: n,
  estimated: z.boolean(),
});
export const InsightDetail = z.object({
  user: InsightUser,
  daily: series,
  jobs: job.array(),
  jobCount: n,
  orders: order.array(),
  orderCount: n,
});
export type InsightDetail = z.infer<typeof InsightDetail>;
