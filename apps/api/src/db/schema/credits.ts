import type { CreditEntryKind } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./columns.ts";
import { apps } from "./hub.ts";

/** Số dư của một người trong một app. Chỉ `services/credits.ts` được sửa, luôn kèm một dòng trong sổ. */
export const creditAccounts = sqliteTable(
  "credit_accounts",
  {
    id: id(),
    appId: text()
      .notNull()
      .references(() => apps.id),
    // Không cascade: xóa người dùng không được làm mất sổ tiền.
    userId: text()
      .notNull()
      .references(() => user.id),
    revision: integer().notNull().default(0),
    balance: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("credit_accounts_app_user_idx").on(table.appId, table.userId),
    // Chốt chặn cuối: nhiều yêu cầu cùng lúc cũng không tiêu quá số dư được.
    check("credit_accounts_balance_check", sql`${table.balance} >= 0`),
  ],
);

/** Sổ credit. Chỉ thêm dòng, không sửa hay xóa. */
export const creditEntries = sqliteTable(
  "credit_entries",
  {
    id: id(),
    accountId: text()
      .notNull()
      .references(() => creditAccounts.id),
    /** Ví dụ "hold:<job>". Unique, nên mỗi việc chỉ ghi sổ được một lần. */
    key: text().notNull().unique(),
    kind: text().$type<CreditEntryKind>().notNull(),
    amount: integer().notNull(),
    jobId: text(),
    lotId: text(),
    balanceAfter: integer(),
    note: text().notNull().default(""),
    /** Email nhân sự, chỉ có khi `kind` là "grant" hoặc khi nhân sự kết luận job. */
    createdBy: text(),
    createdAt: createdAt(),
  },
  (table) => [index("credit_entries_account_idx").on(table.accountId, table.createdAt)],
);
