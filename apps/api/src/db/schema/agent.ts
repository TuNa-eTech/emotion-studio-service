import { apps } from "./hub.ts";
import type { ProbeCheck, AgentFeature, AgentFailure, FinishTurn } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { sqliteTable, integer, text, index, uniqueIndex, primaryKey } from "drizzle-orm/sqlite-core";
import { createdAt, timestamp } from "./columns.ts";
import { aiJobs } from "./ai.ts";
const job = () =>
  text()
    .notNull()
    .references(() => aiJobs.id);
export const agentTurns = sqliteTable(
  "agent_turns",
  {
    jobId: job().primaryKey(),
    feature: text().$type<AgentFeature>().notNull(),
    costMicros: integer().notNull().default(0),
    ceilingCredits: integer().notNull(),
    closingAt: timestamp(),
    outcome: text().$type<FinishTurn["outcome"]>(),
    expiresAt: timestamp().notNull(),
  },
  (t) => [index("agent_expiry").on(t.expiresAt)],
);
export const agentCalls = sqliteTable(
  "agent_calls",
  {
    jobId: job(),
    key: text().notNull(),
    ordinal: integer().notNull(),
    status: text().$type<"running" | "done" | "failed">().notNull(),
    billed: integer({ mode: "boolean" }).notNull().default(false),
    estimated: integer({ mode: "boolean" }).notNull().default(true),
    inputTokens: integer().notNull(),
    cachedTokens: integer().notNull(),
    outputTokens: integer().notNull().default(0),
    costMicros: integer().notNull().default(0),
    reservedMicros: integer().notNull(),
    httpStatus: integer(),
    failure: text().$type<AgentFailure["code"]>(),
    providerRequestId: text(),
    startedAt: createdAt(),
    finishedAt: timestamp(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.key] }),
    uniqueIndex("agent_order").on(t.jobId, t.ordinal),
    uniqueIndex("agent_running")
      .on(t.jobId)
      .where(sql`status='running'`),
    index("agent_day").on(t.startedAt),
  ],
);

export const agentTests = sqliteTable(
  "agent_tests",
  {
    id: text().primaryKey(),
    appId: text()
      .notNull()
      .references(() => apps.id),
    actor: text().notNull(),
    provider: text().notNull(),
    providerAccountId: text().notNull(),
    model: text().notNull(),
    mapping: text().notNull(),
    checks: text({ mode: "json" }).$type<ProbeCheck[]>().notNull(),
    costMicros: integer().notNull().default(0),
    reservedMicros: integer().notNull(),
    createdAt: createdAt(),
    finishedAt: timestamp(),
  },
  (t) => [index("agent_test_day").on(t.appId, t.createdAt)],
);
