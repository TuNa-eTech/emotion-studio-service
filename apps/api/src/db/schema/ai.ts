import type { AiJobStatus, AiRequest } from "@app-hub/contracts";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, timestamp } from "./columns.ts";
import { creditAccounts } from "./credits.ts";

export const aiJobs = sqliteTable(
  "ai_jobs",
  {
    id: id(),
    accountId: text()
      .notNull()
      .references(() => creditAccounts.id),
    requestKey: text().notNull(),
    request: text({ mode: "json" }).$type<AiRequest>().notNull(),
    provider: text().notNull(),
    status: text().$type<AiJobStatus>().notNull().default("queued"),
    /** Giá lúc tạo job. Đổi bảng giá sau đó không ảnh hưởng job này. */
    creditsPer1000: integer().notNull(),
    heldCredits: integer().notNull(),
    chargedCredits: integer(),
    /** Lượng dùng do nhà cung cấp báo, để đối chiếu hóa đơn. */
    units: integer(),
    providerRequestId: text(),
    resultKey: text(),
    error: text(),
    createdAt: createdAt(),
    startedAt: timestamp(),
    finishedAt: timestamp(),
  },
  (table) => [
    uniqueIndex("ai_jobs_account_request_idx").on(table.accountId, table.requestKey),
    index("ai_jobs_status_idx").on(table.status, table.createdAt),
  ],
);
