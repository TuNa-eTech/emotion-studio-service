import { z } from "zod";
import { AiKind } from "./ai.ts";
import { Id, Timestamp } from "./common.ts";

/** Credit luôn là số nguyên, để không bao giờ sai lệch do làm tròn số thực. */
const Credits = z.number().int();

export const AiQuota = z.object({
  kind: AiKind,
  limit: Credits.nonnegative(),
  used: Credits.nonnegative(),
  held: Credits.nonnegative(),
  resetsAt: Timestamp.nullable(),
});
export type AiQuota = z.infer<typeof AiQuota>;
export const AiAccess = z
  .object({
    plan: z.enum(["free", "trial", "pro"]),
    enabled: z.boolean(),
    availableCredits: Credits.nonnegative(),
    periodCredits: Credits.nonnegative(),
    topUpCredits: Credits.nonnegative(),
    heldCredits: Credits.nonnegative(),
    lockedCredits: Credits.nonnegative(),
    expiredCredits: Credits.nonnegative(),
    manualCredits: Credits.nonnegative(),
    hasPolarCredits: z.boolean().optional(),
    periodEnd: Timestamp.nullable(),
    quotas: z.array(AiQuota),
  })
  .meta({ id: "AiAccess" });
export type AiAccess = z.infer<typeof AiAccess>;

/** Số credit còn dùng được, đã trừ phần đang giữ cho các job chưa xong. */
export const CreditBalance = AiAccess.partial().extend({ balance: Credits }).meta({ id: "CreditBalance" });
export type CreditBalance = z.infer<typeof CreditBalance>;

/**
 * - `grant`: nhân sự cộng credit.
 * - `hold`: giữ trước khi chạy job.
 * - `settle`: kết thúc job, trả lại phần đã giữ mà không dùng tới (có thể là 0).
 */
export const CreditEntryKind = z.enum(["grant", "hold", "settle", "expire", "adjustment", "reversal"]);
export type CreditEntryKind = z.infer<typeof CreditEntryKind>;

export const CreditSource = z.enum(["manual", "topup", "trial", "pro"]);
export type CreditSource = z.infer<typeof CreditSource>;
export const CreditAllocation = z.object({
  source: CreditSource,
  expiresAt: Timestamp.nullable(),
  held: Credits,
  charged: Credits.nullable(),
  adjusted: Credits,
});
export type CreditAllocation = z.infer<typeof CreditAllocation>;

/** Một dòng trong sổ. Cộng mọi `amount` của một người luôn ra đúng số dư. */
export const CreditEntry = z
  .object({
    id: Id,
    kind: CreditEntryKind,
    amount: Credits,
    jobId: Id.nullable(),
    note: z.string(),
    createdAt: Timestamp,
    balanceAfter: Credits.nullable().optional(),
    source: CreditSource.nullable().optional(),
    allocations: z.array(CreditAllocation).optional(),
    expiresAt: Timestamp.nullable().optional(),
  })
  .meta({ id: "CreditEntry" });
export type CreditEntry = z.infer<typeof CreditEntry>;

export const GrantAmount = Credits.positive().max(10_000_000);
export const GrantCredits = z
  .object({
    /** Tạo một lần cho mỗi lần bấm nút. Gửi lại cùng mã thì không cộng thêm. */
    requestKey: z.uuid(),
    email: z.email(),
    amount: GrantAmount,
    note: z.string().max(500),
  })
  .meta({ id: "GrantCredits" });
export type GrantCredits = z.infer<typeof GrantCredits>;

// Chỉ API quản trị trả mã và số dư lô, không trả mã đơn hoặc khóa nghiệp vụ.
const AdminLot = z.object({
  id: Id,
  amount: Credits,
  remaining: Credits,
  held: Credits,
  spent: Credits,
  frozen: z.boolean(),
  expired: Credits,
  reversed: Credits,
});
export const AdminCreditEntry = CreditEntry.extend({
  lot: AdminLot.nullable(),
  allocations: z.array(CreditAllocation.extend({ lot: AdminLot })).optional(),
});
export type AdminCreditEntry = z.infer<typeof AdminCreditEntry>;
export const AdminLedgerPage = z.object({ items: z.array(AdminCreditEntry), next: Id.nullable() });
