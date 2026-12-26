import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { id, createdAt } from "./columns.ts";
import { apps } from "./hub.ts";
import { aiJobs } from "./ai.ts";
const app = () =>
  text()
    .notNull()
    .references(() => apps.id);
export const reportChanges = sqliteTable(
  "report_changes",
  {
    id: id(),
    appId: app(),
    jobId: text()
      .notNull()
      .references(() => aiJobs.id),
    actor: text().notNull(),
    reason: text().notNull(),
    reference: text().notNull(),
    previous: integer(),
    actualMicros: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("report_reference").on(t.appId, t.jobId, t.reference)],
);
export const reportRules = sqliteTable(
  "report_rules",
  {
    id: id(),
    appId: app(),
    scope: text().notNull(),
    target: text().notNull(),
    cycle: text().notNull(),
    limitMicros: integer().notNull(),
    enabled: integer().notNull(),
    actor: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("report_scope").on(t.appId, t.cycle, t.scope, t.target)],
);
export const reportAlerts = sqliteTable(
  "report_alerts",
  {
    id: id(),
    appId: app(),
    ruleId: text()
      .notNull()
      .references(() => reportRules.id),
    period: text().notNull(),
    reason: text().notNull(),
    limitMicros: integer().notNull(),
    confirmed: integer().notNull(),
    estimated: integer().notNull(),
    pending: integer().notNull(),
    missing: integer().notNull(),
    active: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("report_alert_once").on(
      t.appId,
      t.ruleId,
      t.period,
      t.reason,
      t.limitMicros,
    ),
  ],
);
