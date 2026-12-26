import type { CreditEntryKind } from "@app-hub/contracts";
import { eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { batchGuards, creditAccounts, creditEntries } from "../db/schema/index.ts";
import { AppError } from "../lib/errors.ts";

export const guard = (db: Db, condition: SQL) =>
  db.insert(batchGuards).select(sql`SELECT 1 WHERE NOT coalesce((${condition}),0)`);
export const walletGuard = (db: Db, accountId: string, revision: number) =>
  guard(db, sql`EXISTS (SELECT 1 FROM credit_accounts WHERE id=${accountId} AND revision=${revision})`);

export function constraintNamed(error: unknown, ...names: string[]) {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const message = cause.message;
    if (names.some((name) => message.includes("constraint failed: " + name))) return true;
  }
  return false;
}

export const stale = (error: unknown) => constraintNamed(error, "studio_stale");

/** Chỉ thử lại tranh chấp phiên bản trước khi có bất cứ hiệu ứng bên ngoài nào. */
export async function writeConsistently<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 8; i++) {
    try {
      return await work();
    } catch (error) {
      if (!stale(error)) throw error;
    }
  }
  throw new AppError("conflict", "Ví vừa thay đổi, vui lòng kiểm tra lại");
}

interface Movement {
  accountId: string;
  key: string;
  amount: number;
  kind: CreditEntryKind;
  lotId?: string | SQL;
  jobId?: string;
  note?: string;
  actor?: string;
  when?: SQL;
}

/** Ghi số dư sau biến động trong chính giao dịch. Khóa nghiệp vụ là duy nhất kể cả khi số tiền bằng 0. */
export function move(db: Db, m: Movement) {
  if (!Number.isSafeInteger(m.amount)) throw new AppError("invalid_state", "Số credit vượt giới hạn");
  const when = m.when ?? sql`1`;
  const at = Date.now();
  return [
    guard(
      db,
      sql`NOT (${when}) OR EXISTS (SELECT 1 FROM credit_accounts WHERE id=${m.accountId}
      AND balance + ${m.amount} BETWEEN 0 AND 9007199254740991)`,
    ),
    db
      .update(creditAccounts)
      .set({ balance: sql`balance + ${m.amount}`, revision: sql`revision+1`, updatedAt: new Date(at) })
      .where(sql`id=${m.accountId} AND (${when})`),
    db.insert(creditEntries).select(
      db
        .select({
          id: sql<string>`${crypto.randomUUID()}`.as("id"),
          accountId: creditAccounts.id,
          key: sql<string>`${m.key}`.as("key"),
          kind: sql<CreditEntryKind>`${m.kind}`.as("kind"),
          amount: sql<number>`${m.amount}`.as("amount"),
          jobId: sql<string | null>`${m.jobId ?? null}`.as("jobId"),
          lotId: sql<string | null>`${m.lotId ?? null}`.as("lotId"),
          balanceAfter: creditAccounts.balance,
          note: sql<string>`${m.note ?? ""}`.as("note"),
          createdBy: sql<string | null>`${m.actor ?? null}`.as("createdBy"),
          createdAt: sql<Date>`${at}`.as("createdAt"),
        })
        .from(creditAccounts)
        .where(sql`id=${m.accountId} AND (${when})`),
    ),
  ] as const;
}

export const bump = (db: Db, accountId: string) =>
  db
    .update(creditAccounts)
    .set({ revision: sql`revision+1`, updatedAt: new Date() })
    .where(sql`id=${accountId}`);

/** Giữ phiên bản ví đọc được lúc này cho tới khi ghi: ví đổi ở giữa thì cả giao dịch hỏng và phải tính lại. */
export async function lockWallet(db: Db, accountId: string) {
  const row = await db
    .select({ revision: creditAccounts.revision })
    .from(creditAccounts)
    .where(eq(creditAccounts.id, accountId))
    .get();
  if (!row) throw new AppError("invalid_state", "Không tìm thấy ví");
  return [walletGuard(db, accountId, row.revision), bump(db, accountId)] as const;
}

export function insufficient(requiredCredits: number, availableCredits: number) {
  return new AppError("insufficient_credit", "Không đủ credit để thực hiện yêu cầu", {
    requiredCredits,
    availableCredits,
    shortfallCredits: requiredCredits - availableCredits,
  });
}
