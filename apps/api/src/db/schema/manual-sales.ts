import { sql } from "drizzle-orm";
import { check, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { timestamp } from "./columns.ts";
import { apps } from "./hub.ts";
import { manualGrants } from "./manual-grants.ts";

const fields = () => ({
  appId: text()
    .notNull()
    .references(() => apps.id),
  requestKey: text()
    .notNull()
    .references(() => manualGrants.requestKey),
  vndPerUsd: integer(),
  feeMinor: integer(),
  revision: integer().notNull(),
  actor: text().notNull(),
  updatedAt: timestamp().notNull(),
});

/** Chốt theo đơn, không tính lại theo tỷ giá hiện hành của danh mục. */
export const manualSaleFinance = sqliteTable("manual_sale_finance", fields(), (t) => [
  primaryKey({ columns: [t.requestKey] }),
  check("manual_sale_fx", sql`${t.vndPerUsd} IS NULL OR ${t.vndPerUsd} BETWEEN 1000 AND 1000000`),
  check("manual_sale_fee", sql`${t.feeMinor} IS NULL OR ${t.feeMinor} >= 0`),
  check("manual_sale_revision", sql`${t.revision} > 0`),
]);

/** Biên nhận và ví gốc giữ nguyên khi đối soát. */
export const manualSaleFinanceChanges = sqliteTable(
  "manual_sale_finance_changes",
  {
    ...fields(),
    atIssue: integer({ mode: "boolean" }).notNull().default(false),
    previousRate: integer(),
    previousFee: integer(),
    reason: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.requestKey, t.revision] })],
);
