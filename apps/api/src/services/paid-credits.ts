import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { creditAccounts, creditLots } from "../db/schema/index.ts";
import { AppError } from "../lib/errors.ts";
import { bump, guard, move } from "./ledger.ts";

export interface PaidGrant {
  accountId: string;
  orderKey: string;
  amount: number;
  valueCents: number;
  offerVersion: string;
  kind: "topup" | "pro";
  period?: { subscriptionKey: string; startsAt: Date; endsAt: Date };
}

type Order = Pick<PaidGrant, "accountId" | "orderKey">;
const matches = ({ accountId, orderKey }: Order) =>
  sql`accountId=${accountId} AND sourceKey=${orderKey} AND source IN ('pro','topup')`;

export function paidGrantStatements(db: Db, input: PaidGrant, issuedAt = new Date()) {
  const { accountId, amount, valueCents, kind, period, orderKey, offerVersion } = input;
  if (
    !orderKey ||
    !offerVersion ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !Number.isSafeInteger(valueCents) ||
    valueCents < 0 ||
    (kind === "pro") !== !!period ||
    (period && (!period.subscriptionKey || !(period.endsAt > period.startsAt)))
  ) {
    throw new AppError("invalid_state", "Nguồn cấp credit không hợp lệ");
  }
  const id = crypto.randomUUID();
  const startsAt = period?.startsAt ?? issuedAt;
  const activated = startsAt <= issuedAt;
  return [
    db.insert(creditLots).values({
      id,
      accountId,
      amount,
      remaining: amount,
      sourceKey: orderKey,
      source: kind,
      startsAt,
      expiresAt: period?.endsAt,
      subscriptionKey: period?.subscriptionKey,
      offerVersion,
      valueCents,
      activated,
    }),
    ...(activated
      ? move(db, { accountId, amount, lotId: id, kind: "grant", key: "paid:" + orderKey })
      : [bump(db, accountId)]),
  ] as const;
}

export async function getPaidLot(db: Db, accountId: string, orderKey: string) {
  const [lot] = await db
    .select()
    .from(creditLots)
    .where(and(eq(creditLots.accountId, accountId), eq(creditLots.sourceKey, orderKey)));
  if (!lot || (lot.source !== "pro" && lot.source !== "topup")) return null;
  const { remaining, held, spent, amount, reversed, expired } = lot;
  return { remaining, held, spent, amount, reversed, expired };
}

/** Không kéo số dư của đơn khác khi hoàn, kể cả khi lệnh giữ vừa thắng cuộc đua. */
export function paidReversalStatements(db: Db, input: Order & { adjustmentKey: string; amount: number }) {
  const { accountId, adjustmentKey, amount } = input;
  if (!adjustmentKey || !Number.isSafeInteger(amount) || amount <= 0)
    throw new AppError("invalid_state", "Số hoàn không hợp lệ");
  const where = matches(input);
  const active = sql`EXISTS (SELECT 1 FROM credit_lots WHERE ${where} AND activated=1)`;
  const key = "reversal:" + adjustmentKey;
  const lotId = sql`(SELECT id FROM credit_lots WHERE ${where})`;
  return [
    guard(db, sql`EXISTS (SELECT 1 FROM credit_lots WHERE ${where} AND remaining >= ${amount})`),
    db
      .update(creditLots)
      .set({ remaining: sql`remaining-${amount}`, reversed: sql`reversed+${amount}` })
      .where(where),
    ...move(db, { accountId, lotId, amount: -amount, kind: "reversal", key, when: active }),
    ...move(db, { accountId, lotId, amount: 0, kind: "reversal", key, when: sql`NOT ${active}` }),
  ] as const;
}

export function revokePaidPeriodStatements(db: Db, input: Order & { endsAt?: Date }) {
  const at = (input.endsAt ?? new Date()).getTime();
  const where = sql`${matches(input)} AND source='pro'`;
  return [
    guard(db, sql`EXISTS (SELECT 1 FROM credit_lots WHERE ${where})`),
    db
      .update(creditLots)
      .set({ revokedAt: sql`min(coalesce(revokedAt,${at}),${at})` })
      .where(where),
    bump(db, input.accountId),
  ] as const;
}

/** Khóa mọi lô có mã nằm trong `orderKeys` mà chưa khóa. Không có lô nào thì không đổi gì, kể cả phiên bản ví. */
export function holdPaidLotsStatements(db: Db, orderKeys: SQL) {
  const open = sql`source IN ('pro','topup') AND frozen=0 AND sourceKey IN ${orderKeys}`;
  return [
    db
      .update(creditAccounts)
      .set({ revision: sql`revision+1`, updatedAt: new Date() })
      .where(sql`id IN (SELECT accountId FROM credit_lots WHERE ${open})`),
    db.update(creditLots).set({ frozen: true }).where(open),
  ] as const;
}

export function freezePaidLotStatements(db: Db, input: Order & { frozen: boolean }) {
  const where = matches(input);
  return [
    guard(db, sql`EXISTS (SELECT 1 FROM credit_lots WHERE ${where})`),
    db.update(creditLots).set({ frozen: input.frozen }).where(where),
    bump(db, input.accountId),
  ] as const;
}
