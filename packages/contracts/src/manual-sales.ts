import { z } from "zod";
import { Id } from "./common.ts";
import { ManualSaleRate } from "./manual-grants.ts";

export const ManualSalesQuery = z.strictObject({
  search: z.string().trim().max(320).optional(),
  missing: z.boolean().optional(),
  before: Id.optional(),
});

const current = z.object({
  requestKey: Id,
  createdAt: z.int(),
  receivedAt: z.int().nullable(),
  email: z.string(),
  reference: z.string(),
  channel: z.string(),
  amountMinor: z.int().positive(),
  currency: z.enum(["VND", "USD"]),
  vndPerUsd: ManualSaleRate.nullable(),
  feeMinor: z.int().nonnegative().nullable(),
  revision: z.int().nonnegative(),
  updatedAt: z.int().nullable(),
  actor: z.string().nullable(),
  reason: z.string().nullable(),
});
export const ManualSalesList = z.object({ items: z.array(current), next: Id.nullable() });
export type ManualSalesList = z.infer<typeof ManualSalesList>;
export type ManualSalesQuery = z.infer<typeof ManualSalesQuery>;

const change = z.strictObject({
  requestKey: Id,
  revision: z.int().nonnegative(),
  vndPerUsd: ManualSaleRate.nullable(),
  feeMinor: z.int().nonnegative(),
});
export const ManualSalesImport = z.strictObject({
  lines: z
    .array(change)
    .min(1)
    .max(50)
    .refine((lines) => new Set(lines.map((r) => r.requestKey)).size === lines.length),
  reason: z.string().trim().min(1).max(256),
});
const revision = z.string().regex(/^[0-9a-f]{64}$/);
export const ManualSalesPreview = z.object({
  rows: z.array(current.extend({ nextRate: ManualSaleRate.nullable(), nextFee: z.int().nonnegative() })),
  revision,
});
export const ManualSalesApply = ManualSalesImport.extend({ revision });
export type ManualSalesImport = z.infer<typeof ManualSalesImport>;
export type ManualSalesPreview = z.infer<typeof ManualSalesPreview>;
export type ManualSalesApply = z.infer<typeof ManualSalesApply>;
