import type { AiKind } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { aiJobs } from "./ai.ts";
import { createdAt, id, timestamp } from "./columns.ts";
import { creditAccounts } from "./credits.ts";

const account = () =>
  text()
    .notNull()
    .references(() => creditAccounts.id);
const job = () =>
  text()
    .notNull()
    .references(() => aiJobs.id);
const zero = () => integer().notNull().default(0);

/** Một lô cho mỗi lần cấp. Lô Pro cũng là bằng chứng quyền theo kỳ đã trả, độc lập với license cấp tay. */
export const creditLots = sqliteTable(
  "credit_lots",
  {
    id: id(),
    accountId: account(),
    sourceKey: text().notNull().unique(),
    source: text().$type<"trial" | "pro" | "topup" | "manual">().notNull(),
    subscriptionKey: text(),
    offerVersion: text(),
    valueCents: zero(),
    startsAt: timestamp().notNull(),
    expiresAt: timestamp(),
    revokedAt: timestamp(),
    frozen: integer({ mode: "boolean" }).notNull().default(false),
    activated: integer({ mode: "boolean" }).notNull().default(true),
    amount: integer().notNull(),
    remaining: integer().notNull(),
    held: zero(),
    spent: zero(),
    expired: zero(),
    reversed: zero(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("paid_period_unique").on(t.subscriptionKey, t.startsAt),
    index("lots_owner").on(t.accountId, t.source, t.expiresAt),
    index("lots_expiry").on(t.expiresAt, t.remaining),
    index("lots_pending").on(t.activated, t.startsAt),
    check(
      "lot_conservation",
      sql`${t.amount} > 0 AND ${t.amount} <= 9007199254740991
    AND ${t.remaining} >= 0 AND ${t.spent} >= 0 AND ${t.expired} >= 0 AND ${t.held} >= 0 AND ${t.reversed} >= 0
    AND ${t.amount} = ${t.remaining} + ${t.held} + ${t.spent} + ${t.expired} + ${t.reversed}`,
    ),
    check(
      "lot_period",
      sql`(${t.expiresAt} IS NULL OR ${t.expiresAt} > ${t.startsAt})
    AND (${t.source} <> 'pro' OR (${t.subscriptionKey} IS NOT NULL AND ${t.expiresAt} IS NOT NULL))`,
    ),
  ],
);

const lot = () =>
  text()
    .notNull()
    .references(() => creditLots.id);
export const jobAllocations = sqliteTable(
  "job_allocations",
  {
    jobId: job(),
    lotId: lot(),
    ordinal: integer().notNull(),
    held: integer().notNull(),
    charged: integer(),
    adjusted: zero(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.lotId] }),
    uniqueIndex("allocation_order").on(t.jobId, t.ordinal),
    index("allocations_lot").on(t.lotId),
    check(
      "allocation_bounds",
      sql`${t.held} > 0 AND ${t.adjusted} >= 0 AND
    ((${t.charged} IS NULL AND ${t.adjusted} = 0) OR
    (${t.charged} IS NOT NULL AND ${t.charged} BETWEEN ${t.adjusted} AND ${t.held}))`,
    ),
  ],
);

export const quotaCounters = sqliteTable(
  "quota_counters",
  {
    lotId: lot(),
    kind: text().$type<AiKind>().notNull(),
    maximum: integer().notNull(),
    used: zero(),
    held: zero(),
  },
  (t) => [
    primaryKey({ columns: [t.lotId, t.kind] }),
    check("quota_capacity", sql`${t.held} >= 0 AND ${t.used} >= 0 AND ${t.held} + ${t.used} <= ${t.maximum}`),
  ],
);
export const quotaReservations = sqliteTable(
  "quota_reservations",
  {
    jobId: job().primaryKey(),
    lotId: lot(),
    kind: text().$type<AiKind>().notNull(),
    state: text().$type<"held" | "used" | "released">().notNull(),
  },
  (t) => [index("quota_period").on(t.lotId, t.kind, t.state)],
);

/** Bảng luôn trống. Chỉ thử ghi nếu điều kiện kiểm tra trong giao dịch không còn đúng. */
export const batchGuards = sqliteTable(
  "batch_guards",
  {
    stale: integer().notNull(),
  },
  (t) => [check("studio_stale", sql`${t.stale} = 0`)],
);
