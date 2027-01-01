import { type AdminCreditEntry, type CreditBalance, CreditEntry, type GrantCredits } from "@app-hub/contracts";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { creditAccounts, creditEntries, creditLots, jobAllocations } from "../db/schema/index.ts";
import { AppError, isUniqueViolation } from "../lib/errors.ts";
import { move } from "./ledger.ts";
import { requireUserByEmail } from "./licenses.ts";

/*
 * Số dư và sổ luôn đổi cùng nhau trong một `db.batch`, vì D1 chạy cả batch như một transaction.
 * Các hàm trả về câu lệnh (thay vì tự chạy) để nơi gọi ghép thêm thay đổi của job vào cùng transaction đó.
 */

const ownedBy = (appId: string, userId: string) =>
  and(eq(creditAccounts.appId, appId), eq(creditAccounts.userId, userId));

/** Lấy tài khoản credit, tạo với số dư 0 nếu chưa có. */
export async function ensureAccount(
  db: Db,
  appId: string,
  userId: string,
): Promise<{ id: string; balance: number; revision: number }> {
  const [, rows] = await db.batch([
    db.insert(creditAccounts).values({ appId, userId }).onConflictDoNothing(),
    db
      .select({ id: creditAccounts.id, balance: creditAccounts.balance, revision: creditAccounts.revision })
      .from(creditAccounts)
      .where(ownedBy(appId, userId)),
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

export async function listEntries(
  db: Db,
  appId: string,
  userId: string,
  page: { before?: string; limit?: number } = {},
): Promise<CreditEntry[]> {
  return CreditEntry.array().parse(await readEntries(db, appId, userId, page));
}

export async function adminLedger(db: Db, appId: string, userId: string, page: { before?: string; limit?: number }) {
  const limit = page.limit ?? 25;
  const rows = await readEntries(db, appId, userId, { ...page, limit: limit + 1 });
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? items.at(-1)!.id : null };
}
const lotFields = {
  id: creditLots.id,
  amount: creditLots.amount,
  remaining: creditLots.remaining,
  held: creditLots.held,
  spent: creditLots.spent,
  expired: creditLots.expired,
  reversed: creditLots.reversed,
  frozen: creditLots.frozen,
};
async function readEntries(
  db: Db,
  appId: string,
  userId: string,
  page: { before?: string; limit?: number },
): Promise<AdminCreditEntry[]> {
  const rows = await db
    .select({ entry: creditEntries, lot: lotFields, source: creditLots.source, expiresAt: creditLots.expiresAt })
    .from(creditEntries)
    .innerJoin(creditAccounts, eq(creditAccounts.id, creditEntries.accountId))
    .leftJoin(
      creditLots,
      and(eq(creditLots.id, creditEntries.lotId), eq(creditLots.accountId, creditEntries.accountId)),
    )
    .where(
      and(
        ownedBy(appId, userId),
        page.before
          ? sql`credit_entries.rowid < (SELECT rowid FROM credit_entries e
      WHERE e.id=${page.before} AND e.accountId=credit_entries.accountId)`
          : undefined,
      ),
    )
    .orderBy(desc(sql`credit_entries.rowid`))
    .limit(page.limit ?? 200);
  // Giới hạn tham số mỗi truy vấn khi một trang chứa nhiều job.
  const jobs = [...new Set(rows.flatMap(({ entry }) => (entry.jobId ? [entry.jobId] : [])))];
  const allocations = new Map<string, NonNullable<AdminCreditEntry["allocations"]>>();
  for (let i = 0; i < jobs.length; i += 75) {
    const parts = await db
      .select({ part: jobAllocations, lot: lotFields, source: creditLots.source, expiresAt: creditLots.expiresAt })
      .from(jobAllocations)
      .innerJoin(creditLots, eq(creditLots.id, jobAllocations.lotId))
      .innerJoin(creditAccounts, eq(creditAccounts.id, creditLots.accountId))
      .where(and(ownedBy(appId, userId), inArray(jobAllocations.jobId, jobs.slice(i, i + 75))))
      .orderBy(asc(jobAllocations.ordinal));
    for (const { part, source, expiresAt, lot } of parts) {
      const list = allocations.get(part.jobId) ?? [];
      list.push({
        lot,
        source,
        expiresAt: expiresAt?.toISOString() ?? null,
        held: part.held,
        charged: part.charged,
        adjusted: part.adjusted,
      });
      allocations.set(part.jobId, list);
    }
  }
  return rows.map(({ entry, source, expiresAt, lot }) => ({
    lot,
    ...(entry.jobId && { allocations: allocations.get(entry.jobId) }),
    source,
    expiresAt: expiresAt?.toISOString() ?? null,
    balanceAfter: entry.balanceAfter,
    id: entry.id,
    kind: entry.kind,
    amount: entry.amount,
    jobId: entry.jobId,
    note: entry.note,
    createdAt: entry.createdAt.toISOString(),
  }));
}

/** Dùng chung lô và bút toán cho lần cấp riêng lẻ và đơn ngoài hệ thống thanh toán. */
export function manualCreditStatements(
  db: Db,
  input: { accountId: string; amount: number; key: string; note: string; actor: string },
) {
  const lotId = crypto.randomUUID();
  return [
    db.insert(creditLots).values({
      id: lotId,
      accountId: input.accountId,
      amount: input.amount,
      remaining: input.amount,
      sourceKey: input.key,
      source: "manual",
      startsAt: new Date(),
    }),
    ...move(db, { ...input, lotId, kind: "grant" }),
  ] as const;
}

export async function grantCredits(
  db: Db,
  input: GrantCredits & { appId: string; grantedBy: string },
): Promise<CreditBalance> {
  const owner = await requireUserByEmail(db, input.email);
  const account = await ensureAccount(db, input.appId, owner.id);
  const key = `grant:${input.requestKey}`;
  try {
    await db.batch(
      manualCreditStatements(db, {
        accountId: account.id,
        key,
        amount: input.amount,
        note: input.note,
        actor: input.grantedBy,
      }),
    );
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await db.select().from(creditEntries).where(eq(creditEntries.key, key)).get();
    if (existing?.accountId !== account.id || existing.amount !== input.amount) {
      throw new AppError("conflict", "Mã yêu cầu này đã dùng cho một lần cộng credit khác");
    }
  }
  return getBalance(db, input.appId, owner.id);
}
