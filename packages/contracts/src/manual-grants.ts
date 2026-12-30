import { z } from "zod";
import { Entitlement, License, Plan, User } from "./accounts.ts";
import { Id, Timestamp } from "./common.ts";
import { AiAccess, GrantAmount } from "./credits.ts";

export const GrantLookup = z.object({ email: z.string().trim().toLowerCase().pipe(z.email()) });

/** Tách license cấp tay khỏi gói thực tế vì người mua có thể còn kỳ Pro qua Polar. */
export const GrantTarget = z.object({
  email: GrantLookup.shape.email,
  user: User.nullable(),
  pendingLicense: z.boolean(),
  license: License.nullable(),
  entitlement: Entitlement,
  access: AiAccess.nullable(),
});
export type GrantTarget = z.infer<typeof GrantTarget>;

const LicenseChange = z.strictObject({
  plan: Plan,
  expiresAt: Timestamp.nullable(),
  /** null chỉ cho tạo mới, cập nhật phải gửi đúng phiên bản vừa xem. */
  expectedUpdatedAt: Timestamp.nullable(),
});

export const ManualSaleRate = z.int().min(1000).max(1_000_000);

/** Số nguyên theo đồng hoặc cent. Chứng từ và ghi chú nội bộ chỉ hiện trong CMS. */
const Payment = z
  .strictObject({
    channel: z.string().trim().min(1).max(80),
    reference: z.string().trim().min(1).max(100),
    currency: z.enum(["VND", "USD"]),
    amountMinor: z.int().positive(),
    // Giữ nguyên các biên nhận cũ chưa biết phí hoặc tỷ giá.
    feeMinor: z.int().nonnegative().optional(),
    vndPerUsd: ManualSaleRate.optional(),
  })
  .refine(
    (p) => (p.feeMinor === undefined || p.currency === "USD" ? p.vndPerUsd === undefined : p.vndPerUsd !== undefined),
    "Ghi phí theo tiền tệ gốc, chỉ nhập tỷ giá cho đơn VND.",
  );

const Grant = z.strictObject({
  requestKey: Id,
  email: GrantLookup.shape.email,
  /** null là chỉ thị cấp trước cho email chưa xác minh, không thay thế một tài khoản đã tra cứu. */
  userId: z.string().min(1).max(200).nullable(),
  license: LicenseChange.nullable(),
  credits: z.union([z.literal(0), GrantAmount]),
  payment: Payment.nullable(),
  note: z.string().trim().max(500),
});

export const ManualGrant = Grant.superRefine((v, ctx) => {
  if (!v.license && !v.credits)
    ctx.addIssue({ code: "custom", path: ["credits"], message: "Chọn license hoặc nhập số credit cần cấp." });
  if (v.credits && !v.payment && !v.note)
    ctx.addIssue({ code: "custom", path: ["note"], message: "Nhập lý do cấp credit." });
  if (!v.userId && v.license?.expectedUpdatedAt)
    ctx.addIssue({ code: "custom", path: ["license"], message: "Không thể sửa license trước khi xác minh email." });
});
export type ManualGrant = z.infer<typeof ManualGrant>;

/** Khi ghi đơn cho cùng gói đang dùng, giữ nguyên hạn chỉ hợp lệ nếu có thêm credit. */
export function renewalError(
  input: ManualGrant,
  current: Pick<License, "plan" | "status" | "expiresAt" | "updatedAt">,
) {
  const next = input.license;
  if (
    !input.payment ||
    !next ||
    current.status !== "active" ||
    current.plan !== next.plan ||
    !next.expectedUpdatedAt ||
    Date.parse(next.expectedUpdatedAt) !== Date.parse(current.updatedAt)
  )
    return null;
  const before = current.expiresAt ? Date.parse(current.expiresAt) : Infinity;
  const after = next.expiresAt ? Date.parse(next.expiresAt) : Infinity;
  if (after < before) return "Đơn này sẽ rút ngắn hạn đang có. Hãy chọn hạn mới hoặc chỉ cấp credit.";
  if (after === before && !input.credits) return "Đơn chưa thêm quyền lợi. Hãy gia hạn license hoặc cấp thêm credit.";
  return null;
}

export const GrantReceipt = Grant.extend({
  actor: z.string(),
  createdAt: Timestamp,
  receivedAt: Timestamp.nullable(),
  cancelledAt: Timestamp.nullable(),
  cancelledBy: z.string().nullable(),
});
export type GrantReceipt = z.infer<typeof GrantReceipt>;
export const GrantHistoryQuery = z.object({
  search: z.string().trim().max(320).optional(),
  includeFinance: z.boolean().optional(),
  pending: z.boolean().optional(),
  before: Id.optional(),
});
export type GrantHistoryQuery = z.infer<typeof GrantHistoryQuery>;
export const GrantHistory = z.object({ items: z.array(GrantReceipt), next: Id.nullable() });
export type GrantHistory = z.infer<typeof GrantHistory>;
