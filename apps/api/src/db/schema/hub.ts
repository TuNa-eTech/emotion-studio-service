import type { Channel, LicenseStatus, Plan, Platform, PostKind, PublishStatus } from "@app-hub/contracts";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { createdAt, id, timestamp, updatedAt } from "./columns.ts";

export const apps = sqliteTable("apps", {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  tagline: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const appId = () =>
  text()
    .notNull()
    .references(() => apps.id);

/** Một dòng cho mỗi file trong R2. File chỉ dùng được khi `status` là "ready". */
export const files = sqliteTable(
  "files",
  {
    id: id(),
    appId: appId(),
    key: text().notNull().unique(),
    filename: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    sha256: text().notNull(),
    status: text().$type<"uploading" | "ready">().notNull(),
    uploadId: text(),
    uploadedBy: text().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("files_app_idx").on(table.appId)],
);

const fileId = () =>
  text()
    .notNull()
    .references(() => files.id);

export const releases = sqliteTable(
  "releases",
  {
    id: id(),
    appId: appId(),
    version: text().notNull(),
    channel: text().$type<Channel>().notNull(),
    status: text().$type<PublishStatus>().notNull().default("draft"),
    changelog: text().notNull(),
    publishedAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("releases_app_version_idx").on(table.appId, table.version),
    index("releases_latest_idx").on(table.appId, table.channel, table.status, table.publishedAt),
  ],
);

export const releaseAssets = sqliteTable(
  "release_assets",
  {
    releaseId: text()
      .notNull()
      .references(() => releases.id, { onDelete: "cascade" }),
    platform: text().$type<Platform>().notNull(),
    fileId: fileId(),
  },
  (table) => [primaryKey({ columns: [table.releaseId, table.platform] })],
);

export const templates = sqliteTable(
  "templates",
  {
    id: id(),
    appId: appId(),
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    category: text().notNull(),
    status: text().$type<PublishStatus>().notNull().default("draft"),
    previewFileId: text().references(() => files.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("templates_app_slug_idx").on(table.appId, table.slug)],
);

export const templateVariants = sqliteTable(
  "template_variants",
  {
    templateId: text()
      .notNull()
      .references(() => templates.id, { onDelete: "cascade" }),
    slug: text().notNull(),
    name: text().notNull(),
    fileId: fileId(),
  },
  (table) => [primaryKey({ columns: [table.templateId, table.slug] })],
);

export const posts = sqliteTable(
  "posts",
  {
    id: id(),
    appId: appId(),
    kind: text().$type<PostKind>().notNull(),
    slug: text().notNull(),
    title: text().notNull(),
    excerpt: text().notNull(),
    body: text().notNull(),
    status: text().$type<PublishStatus>().notNull().default("draft"),
    publishedAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("posts_app_kind_slug_idx").on(table.appId, table.kind, table.slug)],
);

export const licenses = sqliteTable(
  "licenses",
  {
    id: id(),
    appId: appId(),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    plan: text().$type<Plan>().notNull(),
    status: text().$type<LicenseStatus>().notNull().default("active"),
    expiresAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("licenses_app_user_idx").on(table.appId, table.userId)],
);
