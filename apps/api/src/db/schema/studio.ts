import type { AiCapability, ErrorCode, ModelApproval, StudioProvider, StudioScope, StudioSettings } from "@app-hub/contracts";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, timestamp, updatedAt } from "./columns.ts";
import { creditAccounts } from "./credits.ts";
import { apps } from "./hub.ts";

const app = () =>
  text()
    .notNull()
    .references(() => apps.id);
const account = () =>
  text()
    .notNull()
    .references(() => creditAccounts.id);

export const providerAccounts = sqliteTable(
  "provider_accounts",
  {
    id: id(),
    appId: app(),
    environment: text().notNull(),
    label: text().notNull(),
    provider: text().$type<StudioProvider>().notNull(),
    /** Chỉ có với `custom`. Nằm trong dữ liệu xác thực của khóa, nên sửa cột này thì khóa không giải mã được. */
    baseUrl: text(),
    enabled: integer({ mode: "boolean" }).notNull(),
    revision: integer().notNull(),
    secretVersion: text(),
    fingerprint: text(),
    changedAt: updatedAt(),
  },
  (t) => [uniqueIndex("provider_account_label").on(t.appId, t.environment, t.label)],
);

export const secretVersions = sqliteTable(
  "secret_versions",
  {
    id: id(),
    providerAccountId: text()
      .notNull()
      .references(() => providerAccounts.id),
    ciphertext: text().notNull(),
    iv: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("secret_history").on(t.providerAccountId, t.createdAt)],
);

/** Có hàng nghĩa là đã duyệt. Thu hồi thì xóa hàng, lịch sử nằm ở `studio_audit`. */
export const modelApprovals = sqliteTable(
  "model_approvals",
  {
    id: id(),
    providerAccountId: text()
      .notNull()
      .references(() => providerAccounts.id),
    model: text().notNull(),
    capability: text().$type<ModelApproval["capability"]>().notNull(),
    /** Kết quả của `mappingKey`. Đổi cách gọi thì phải duyệt lại. */
    mapping: text().notNull().default(""),
    actor: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("model_approval").on(t.providerAccountId, t.model, t.capability, t.mapping)],
);

export const studioAudit = sqliteTable(
  "studio_audit",
  {
    id: id(),
    appId: app(),
    actor: text().notNull(),
    action: text().notNull(),
    subject: text().notNull(),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("studio_audit_lookup").on(t.appId, t.createdAt)],
);

/** Ghi nối tiếp. Bản công bố mới nhất theo từng phạm vi là bản đang dùng. */
export const studioVersions = sqliteTable(
  "studio_versions",
  {
    id: id(),
    appId: app(),
    scope: text().$type<StudioScope>().notNull(),
    revision: integer().notNull(),
    published: integer({ mode: "boolean" }).notNull(),
    settings: text({ mode: "json" }).$type<StudioSettings>().notNull(),
    actor: text().notNull(),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("studio_revision").on(t.appId, t.scope, t.revision),
    index("studio_published").on(t.appId, t.scope, t.published, t.revision),
  ],
);

export const aiQuotes = sqliteTable(
  "ai_quotes",
  {
    id: id(),
    accountId: account(),
    requestKey: text(),
    digest: text().notNull(),
    version: text()
      .notNull()
      .references(() => studioVersions.id),
    requiredCredits: integer().notNull(),
    quality: text().notNull(),
    refundPercent: integer().notNull(),
    expiresAt: timestamp().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("quote_expiry").on(t.expiresAt)],
);
export const deniedIntents = sqliteTable(
  "denied_intents",
  {
    id: id(),
    accountId: account(),
    requestKey: text().notNull(),
    capability: text().$type<AiCapability>().notNull(),
    code: text().$type<ErrorCode>().notNull(),
    requiredCredits: integer(),
    availableCredits: integer(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("denied_intent").on(t.accountId, t.requestKey),
    index("denied_period").on(t.createdAt, t.capability),
  ],
);
