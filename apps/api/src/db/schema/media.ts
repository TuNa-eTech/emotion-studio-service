import type { AiAsset, MediaSafety } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { aiJobs } from "./ai.ts";
import { user } from "./auth.ts";
import { createdAt, id, timestamp } from "./columns.ts";
import { apps } from "./hub.ts";

const appId = () =>
  text()
    .notNull()
    .references(() => apps.id);
const jobId = () =>
  text()
    .notNull()
    .references(() => aiJobs.id);

export type MediaMetadata = {
  width: number;
  height: number;
  durationMs: number | null;
  hasAudio: boolean;
  codec: AiAsset["codec"] | "pcm";
  sha256: string;
};

export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: id(),
    appId: appId(),
    userId: text()
      .notNull()
      .references(() => user.id),
    key: text().notNull().unique(),
    uploadId: text(),
    state: text().notNull().$type<"uploading" | "checking" | "ready" | "deleting">(),
    mimeType: text().notNull().$type<AiAsset["mimeType"]>(),
    sizeBytes: integer().notNull(),
    metadata: text({ mode: "json" }).$type<MediaMetadata>(),
    createdAt: createdAt(),
    expiresAt: timestamp().notNull(),
  },
  (t) => [
    check("media_upload_limit", sql`${t.sizeBytes} > 0`),
    index("media_owner").on(t.appId, t.userId, t.expiresAt),
    index("media_expiry").on(t.expiresAt),
  ],
);

export const mediaParts = sqliteTable(
  "media_parts",
  {
    assetId: text()
      .notNull()
      .references(() => mediaAssets.id, { onDelete: "cascade" }),
    partNumber: integer().notNull(),
    etag: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.partNumber] })],
);

// Giữ dấu vân tay và thứ tự sau khi đã xóa tệp theo hạn lưu.
export const mediaJobAssets = sqliteTable(
  "media_job_assets",
  {
    jobId: jobId(),
    position: integer().notNull(),
    assetId: text().notNull(),
    role: text().notNull(),
    sha256: text().notNull(),
    durationMs: integer(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.position] }),
    index("media_in_use").on(t.assetId, t.jobId),
    check("media_asset_required", sql`length(${t.sha256}) = 64`),
  ],
);

export const mediaSafety = sqliteTable("media_safety", {
  appId: appId().primaryKey(),
  paused: integer({ mode: "boolean" }).notNull(),
  epoch: integer().notNull().default(0),
  dailyMicros: integer().notNull(),
  unknownCostLimitMicros: integer(),
  maxConcurrent: integer().notNull(),
  maxPerMinute: integer().notNull(),
});

export const mediaSafetyAudit = sqliteTable("media_safety_audit", {
  id: id(),
  appId: appId(),
  actor: text().notNull(),
  reason: text().notNull(),
  settings: text({ mode: "json" }).notNull().$type<MediaSafety>(),
  createdAt: createdAt(),
});

// Một lệnh tạo duy nhất mỗi job. Mã gọi tồn tại trước khi có mã dịch vụ.
// budgetMicros là hạn mức rủi ro khi không có dự toán, không phải giá vốn.
export const providerCalls = sqliteTable(
  "provider_calls",
  {
    id: id(),
    jobId: jobId().unique(),
    appId: appId(),
    provider: text().notNull(),
    providerAccountId: text().notNull(),
    credentialVersion: text(),
    model: text().notNull(),
    externalId: text(),
    format: text().notNull(),
    unit: text().notNull(),
    units: integer().notNull(),
    epoch: integer().notNull(),
    budgetMicros: integer().notNull(),
    estimatedMicros: integer(),
    actualMicros: integer(),
    source: text().$type<"provider" | "review" | "unsubmitted">(),
    verifiedAt: timestamp(),
    createdAt: createdAt(),
    submittedAt: timestamp(),
    closedAt: timestamp(),
  },
  (t) => [
    check("media_budget_required", sql`${t.budgetMicros} >= 0`),
    check("media_cost_range", sql`${t.units} > 0 and ${t.estimatedMicros} >= 0 and ${t.actualMicros} >= 0`),
    uniqueIndex("media_external_ref").on(t.appId, t.providerAccountId, t.externalId),
    index("media_active").on(t.appId, t.closedAt),
    index("media_admitted").on(t.appId, t.createdAt),
    index("media_spend").on(t.appId, t.submittedAt),
  ],
);

export type MediaPhase = "queued" | "submitting" | "polling" | "fetching" | "settling" | "review" | "done";
export type MediaOutcome = "success" | "unsubmitted" | "unbilled" | "billed_failure" | "undelivered";

export const mediaSteps = sqliteTable(
  "media_steps",
  {
    jobId: jobId().primaryKey(),
    phase: text().notNull().$type<MediaPhase>(),
    outcome: text().$type<MediaOutcome>(),
    lease: text(),
    attempts: integer().notNull().default(0),
    nextAt: timestamp(),
    deadline: timestamp().notNull(),
    reason: text(),
  },
  (t) => [index("media_due").on(t.nextAt)],
);

export const mediaOutputs = sqliteTable(
  "media_outputs",
  {
    jobId: jobId(),
    position: integer().notNull(),
    key: text().notNull().unique(),
    sizeBytes: integer(),
    mimeType: text(),
    metadata: text({ mode: "json" }).$type<MediaMetadata>(),
    extensionMode: text().$type<"full" | "tail">(),
    sourceDurationMs: integer(),
    expiresAt: timestamp().notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.position] }), index("media_output_expiry").on(t.expiresAt)],
);
