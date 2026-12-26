import { env } from "cloudflare:workers";
import type { Db } from "../db/client.ts";
import { requireStudioRole } from "../auth/studio.ts";
import { ensureAccount } from "./credits.ts";
import { media, type MediaPort } from "./media-port.ts";
import {
  freezePaidLotStatements,
  getPaidLot,
  paidGrantStatements,
  paidReversalStatements,
  revokePaidPeriodStatements,
} from "./paid-credits.ts";
import { settleManagedJob } from "./settlement.ts";
import { requireAiAccess } from "./studio-access.ts";
import { canSubmit, loadCredential } from "./studio-config.ts";

/** Cổng của worker xử lý tư liệu, không phụ thuộc cấu trúc bảng chi phí. */
export const coreRuntime = {
  requireAiAccess: (db: Db, appId: string, userId: string) => requireAiAccess(db, appId, userId, env),
  requireStudioRole,
  canSubmit,
  loadCredential,
  settleManagedJob,
};

/** Hai giao diện dùng chung lúc khởi tạo Worker. Chỉ nối với module nội bộ được đóng gói cùng API. */
export function connectMedia(worker: MediaPort, runtime: Record<keyof typeof coreRuntime, unknown>) {
  Object.assign(media, worker);
  Object.assign(runtime, coreRuntime);
}

export const billingLedger = {
  account: async (db: Db, appId: string, userId: string) => (await ensureAccount(db, appId, userId)).id,
  grant: paidGrantStatements,
  reverse: paidReversalStatements,
  endPeriod: revokePaidPeriodStatements,
  freeze: freezePaidLotStatements,
  lot: getPaidLot,
};
