import type { AiJobStatus, AiRequest, ModelMapping, PriceRule, PriceFormula, StudioProvider } from "@app-hub/contracts";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt, id, timestamp } from "./columns.ts";
import { creditAccounts } from "./credits.ts";

export interface JobSnapshot {
  agent?: import("@app-hub/contracts").AgentModelSettings & { effort: import("@app-hub/contracts").AgentEffort | null };
  version: string;
  quality: string;
  model: string;
  /** Cách gọi lúc nhận job. Đổi danh mục sau đó không đổi cách tra cứu job đang chạy. */
  mapping?: ModelMapping;
  provider: StudioProvider;
  providerAccountId: string;
  credentialVersion?: string;
  refundPercent: number;
  refundSource: "model" | "provider" | "default";
  price: PriceRule;
  formula: PriceFormula;
  creditsPerUsd: number;
  estimatedMicros: number | null;
  units: number;
  digest: string;
  plan: "free" | "pro" | "trial";
  /** Lượt chat giữ trọn từ lô cấp tay vẫn chạy khi số dư khả dụng đã về 0. */
  manualOnly?: boolean;
}

export const aiJobs = sqliteTable(
  "ai_jobs",
  {
    id: id(),
    accountId: text()
      .notNull()
      .references(() => creditAccounts.id),
    requestKey: text().notNull(),
    request: text({ mode: "json" }).$type<AiRequest>().notNull(),
    snapshot: text({ mode: "json" }).$type<JobSnapshot>(),
    quoteId: text().unique(),
    adjustedCredits: integer().notNull().default(0),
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
