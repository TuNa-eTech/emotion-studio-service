import { z } from "zod";
import { Id, Timestamp } from "./common.ts";

/** Credit luôn là số nguyên, để không bao giờ sai lệch do làm tròn số thực. */
const Credits = z.number().int();

/** Số credit còn dùng được, đã trừ phần đang giữ cho các job chưa xong. */
export const CreditBalance = z.object({ balance: Credits }).meta({ id: "CreditBalance" });
export type CreditBalance = z.infer<typeof CreditBalance>;

/**
 * - `grant`: nhân sự cộng credit.
 * - `hold`: giữ trước khi chạy job.
 * - `settle`: kết thúc job, trả lại phần đã giữ mà không dùng tới (có thể là 0).
 */
export const CreditEntryKind = z.enum(["grant", "hold", "settle"]);
export type CreditEntryKind = z.infer<typeof CreditEntryKind>;

/** Một dòng trong sổ. Cộng mọi `amount` của một người luôn ra đúng số dư. */
export const CreditEntry = z
  .object({ id: Id, kind: CreditEntryKind, amount: Credits, jobId: Id.nullable(), note: z.string(), createdAt: Timestamp })
  .meta({ id: "CreditEntry" });
export type CreditEntry = z.infer<typeof CreditEntry>;

export const GrantCredits = z
  .object({
    /** Tạo một lần cho mỗi lần bấm nút. Gửi lại cùng mã thì không cộng thêm. */
    requestKey: z.uuid(),
    email: z.email(),
    amount: Credits.positive().max(10_000_000),
    note: z.string().max(500),
  })
  .meta({ id: "GrantCredits" });
export type GrantCredits = z.infer<typeof GrantCredits>;
