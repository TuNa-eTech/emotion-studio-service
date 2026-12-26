import type { PaidLot } from "@app-hub/contracts";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Db } from "../../db/client.ts";

/*
 * Chỗ nối giữa thanh toán và ví credit. Thanh toán không tự ghi ví: nó xin các câu lệnh rồi ghép vào
 * cùng `db.batch` với đơn và kỳ, nên tiền, quyền và credit luôn đổi cùng nhau hoặc không đổi gì.
 *
 * Mỗi hàm ghi phải làm hỏng cả batch (vi phạm UNIQUE hoặc CHECK) khi mã đã dùng hoặc không đủ credit,
 * không được âm thầm bỏ qua.
 */
export type Statement = BatchItem<"sqlite">;

export interface PaidGrant {
  accountId: string;
  /** Duy nhất theo môi trường, tổ chức và đơn. Trùng thì cả batch phải hỏng. */
  orderKey: string;
  amount: number;
  /** Tiền khách trả cho lô này, sau giảm giá, chưa gồm thuế. Dùng để phân bổ doanh thu. */
  valueCents: number;
  offerVersion: string;
  kind: "topup" | "pro";
  /** Bắt buộc với Pro. Kỳ tương lai chưa dùng được cho tới `startsAt`. */
  period?: { subscriptionKey: string; startsAt: Date; endsAt: Date };
}

export interface BillingLedger {
  account(db: Db, appId: string, userId: string): Promise<string>;
  /** Gọi trước khi đọc lô. Các câu lệnh trả về làm hỏng batch với lỗi `studio_stale` nếu ví đã đổi từ lúc đó. */
  lock(db: Db, accountId: string): Promise<readonly Statement[]>;
  grant(db: Db, input: PaidGrant): readonly Statement[];
  /** Thu hồi credit chưa dùng của đúng lô này, kể cả khi lô đang bị đóng băng. Thiếu thì hỏng batch. */
  reverse(db: Db, input: { accountId: string; orderKey: string; adjustmentKey: string; amount: number }): readonly Statement[];
  /** Chấm dứt kỳ Pro của đơn này tại `endsAt`. Lô nạp thêm không bị ảnh hưởng. */
  endPeriod(db: Db, input: { accountId: string; orderKey: string; endsAt: Date }): readonly Statement[];
  /** Khóa hoặc mở phần chưa dùng của lô trong lúc tranh chấp. Chưa có thì chỉ báo cho nhân sự. */
  freeze?(db: Db, input: { accountId: string; orderKey: string; frozen: boolean }): readonly Statement[];
  /** Khóa các lô có mã trong câu truy vấn này. Không được làm hỏng batch khi không có lô nào khớp. */
  hold?(db: Db, orderKeys: SQL): readonly Statement[];
  /** `remaining` là phần còn thu hồi được, không gồm phần đang giữ. */
  lot(db: Db, accountId: string, orderKey: string): Promise<PaidLot | null>;
}

let bound: BillingLedger | null = null;

/** Gọi một lần lúc Worker khởi động. Chưa nối thì không bán được, và đơn đã thu nằm chờ chứ không mất. */
export function bindLedger(ledger: BillingLedger | null): void {
  bound = ledger;
}
export const ledgerReady = () => bound !== null;
/** Ví đang nối, hoặc null. Dùng ở nơi chưa có ví thì cũng chưa có lô nào để khóa. */
export const currentLedger = () => bound;

export class LedgerUnavailable extends Error {
  constructor() {
    super("Chưa nối ví credit với thanh toán");
  }
}

export function requireLedger(): BillingLedger {
  if (!bound) throw new LedgerUnavailable();
  return bound;
}

/** `db.batch` đòi ít nhất một câu lệnh ở mức kiểu. */
export const runBatch = (db: Db, first: Statement, ...rest: readonly Statement[]) => db.batch([first, ...rest]);
