import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { apps } from "./hub.ts";
import { createdAt } from "./columns.ts";

// Tách lượt thử nội bộ khỏi ai_jobs. Không tạo tài khoản hay bút toán ví cho nhân sự.
export const trialSpend = sqliteTable(
  "trial_spend",
  {
    id: text().primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id),
    providerAccountId: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    kind: text().notNull(),
    externalId: text(),
    estimatedMicros: integer(),
    actualMicros: integer(),
    status: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("trial_period").on(t.appId, t.createdAt)],
);
