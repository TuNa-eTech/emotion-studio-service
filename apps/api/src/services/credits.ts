import type { CreditBalance, CreditEntry, GrantCredits } from "@app-hub/contracts";
import { and, desc, eq, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { creditAccounts, creditEntries } from "../db/schema/index.ts";
import { AppError, isUniqueViolation } from "../lib/errors.ts";
import { requireUserByEmail } from "./licenses.ts";

/*
 * Số dư và sổ luôn đổi cùng nhau trong một `db.batch`, vì D1 chạy cả batch như một transaction.
 * Các hàm trả về câu lệnh (thay vì tự chạy) để nơi gọi ghép thêm thay đổi của job vào cùng transaction đó.
 */

const ownedBy = (appId: string, userId: string) =>
  and(eq(creditAccounts.appId, appId), eq(creditAccounts.userId, userId));

/** Lấy tài khoản credit, tạo với số dư 0 nếu chưa có. */
export async function ensureAccount(db: Db, appId: string, userId: string): Promise<{ id: string; balance: number }> {
  const [, rows] = await db.batch([
    db.insert(creditAccounts).values({ appId, userId }).onConflictDoNothing(),
    db.select({ id: creditAccounts.id, balance: creditAccounts.balance }).from(creditAccounts).where(ownedBy(appId, userId)),
  ]);
  const account = rows[0];
  if (!account) throw new Error("credit account missing after insert");
  return account;
}

export async function getBalance(db: Db, appId: string, userId: string): Promise<CreditBalance> {
  const row = await db
    .select({ balance: creditAccounts.balance })
    .from(creditAccounts)
    .where(ownedBy(appId, userId))
    .get();
  return { balance: row?.balance ?? 0 };
}

export async function listEntries(db: Db, appId: string, userId: string): Promise<CreditEntry[]> {
  const rows = await db
    .select({ entry: creditEntries })
    .from(creditEntries)
    .innerJoin(creditAccounts, eq(creditAccounts.id, creditEntries.accountId))
    .where(ownedBy(appId, userId))
    .orderBy(desc(creditEntries.createdAt))
    .limit(200);
  return rows.map(({ entry }) => ({
    id: entry.id,
    kind: entry.kind,
    amount: entry.amount,
    jobId: entry.jobId,
    note: entry.note,
    createdAt: entry.createdAt.toISOString(),
  }));
}

const changeBalance = (db: Db, accountId: string, amount: number, when?: SQL) =>
  db
    .update(creditAccounts)
    .set({ balance: sql`${creditAccounts.balance} + ${amount}`, updatedAt: new Date() })
    .where(and(eq(creditAccounts.id, accountId), when));

export async function grantCredits(
  db: Db,
  input: GrantCredits & { appId: string; grantedBy: string },
): Promise<CreditBalance> {
  const owner = await requireUserByEmail(db, input.email);
  const account = await ensureAccount(db, input.appId, owner.id);
  const key = `grant:${input.requestKey}`;
  try {
    await db.batch([
      db.insert(creditEntries).values({
        accountId: account.id,
        key,
        kind: "grant",
        amount: input.amount,
        note: input.note,
        createdBy: input.grantedBy,
      }),
      changeBalance(db, account.id, input.amount),
    ]);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await db.select().from(creditEntries).where(eq(creditEntries.key, key)).get();
    if (existing?.accountId !== account.id || existing.amount !== input.amount) {
      throw new AppError("conflict", "Mã yêu cầu này đã dùng cho một lần cộng credit khác");
    }
  }
  return getBalance(db, input.appId, owner.id);
}

/** Giữ credit cho job. Không đủ số dư thì CHECK trên bảng làm hỏng cả batch. */
export const holdStatements = (db: Db, input: { accountId: string; jobId: string; amount: number }) =>
  [
    changeBalance(db, input.accountId, -input.amount),
    db.insert(creditEntries).values({
      accountId: input.accountId,
      key: `hold:${input.jobId}`,
      kind: "hold",
      amount: -input.amount,
      jobId: input.jobId,
    }),
  ] as const;

/**
 * Kết thúc phần giữ, trả lại `refund` credit. `when` được kiểm tra bên trong transaction:
 * nếu job đã được chốt ở nơi khác thì không câu lệnh nào có tác dụng.
 */
export const settleStatements = (
  db: Db,
  input: { accountId: string; jobId: string; refund: number; settledBy: string | null; when: SQL },
) =>
  [
    changeBalance(db, input.accountId, input.refund, input.when),
    // Drizzle ghi đủ mọi cột theo thứ tự khai báo trong schema, nên SELECT phải theo đúng thứ tự đó.
    db.insert(creditEntries).select(sql`
      SELECT ${crypto.randomUUID()}, ${input.accountId}, ${`settle:${input.jobId}`}, 'settle', ${input.refund},
             ${input.jobId}, '', ${input.settledBy}, ${Date.now()}
      WHERE ${input.when}
    `),
  ] as const;
