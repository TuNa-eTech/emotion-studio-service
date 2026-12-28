import type { ManualGrant } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { createdAt, timestamp } from "./columns.ts";
import { apps } from "./hub.ts";

/** Nội dung đơn độc lập với Polar. Chỉ thay đổi trạng thái chờ nhận một lần. */
export const manualGrants = sqliteTable(
  "manual_grants",
  {
    requestKey: text().primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id),
    userId: text().references(() => user.id),
    recipientId: text().references(() => user.id),
    receivedAt: timestamp(),
    cancelledAt: timestamp(),
    cancelledBy: text(),
    email: text().notNull(),
    license: text({ mode: "json" }).$type<ManualGrant["license"]>(),
    credits: integer().notNull(),
    payment: text({ mode: "json" }).$type<ManualGrant["payment"]>(),
    referenceKey: text(),
    note: text().notNull(),
    actor: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("manual_grants_reference").on(t.appId, t.referenceKey),
    uniqueIndex("manual_grants_pending_license")
      .on(t.appId, t.email)
      .where(sql`license IS NOT NULL AND receivedAt IS NULL AND cancelledAt IS NULL`),
    index("manual_grants_app").on(t.appId, t.createdAt),
    index("manual_grants_email").on(t.appId, t.email),
    check(
      "manual_grants_amount",
      sql`${t.credits} BETWEEN 0 AND 10000000 AND (${t.license} IS NOT NULL OR ${t.credits} > 0)`,
    ),
    check("manual_grants_payment", sql`(${t.payment} IS NULL) = (${t.referenceKey} IS NULL)`),
    check(
      "manual_grants_state",
      sql`(recipientId IS NULL) = (receivedAt IS NULL)
      AND (cancelledAt IS NULL) = (cancelledBy IS NULL)
      AND (cancelledAt IS NULL OR receivedAt IS NULL)
      AND (userId IS NULL OR recipientId IS userId)`,
    ),
  ],
);
