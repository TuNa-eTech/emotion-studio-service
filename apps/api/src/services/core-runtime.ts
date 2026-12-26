import type { Db } from "../db/client.ts";
import { requireStudioRole } from "../auth/studio.ts";
import { ensureAccount } from "./credits.ts";
import { lockWallet } from "./ledger.ts";
import { media, type MediaPort } from "./media-port.ts";
import type { MediaRuntime } from "./media-runtime.ts";
import {
  freezePaidLotStatements,
  getPaidLot,
  holdPaidLotsStatements,
  paidGrantStatements,
  paidReversalStatements,
  revokePaidPeriodStatements,
} from "./paid-credits.ts";
import { settleManagedJob } from "./settlement.ts";
import { requireAiAccess } from "./studio-access.ts";
import { canSubmit, loadCredential } from "./studio-config.ts";

/** Cổng của worker xử lý tư liệu, không phụ thuộc cấu trúc bảng chi phí. */
export const coreRuntime = {
  requireAiAccess,
  requireStudioRole,
  canSubmit,
  loadCredential,
  settleManagedJob,
} satisfies MediaRuntime;

/** Hai giao diện dùng chung lúc khởi tạo Worker. Chỉ nối với module nội bộ được đóng gói cùng API. */
export function connectMedia(worker: MediaPort, runtime: MediaRuntime) {
  Object.assign(media, worker);
  Object.assign(runtime, coreRuntime);
}

export const billingLedger = {
  account: async (db: Db, appId: string, userId: string) => (await ensureAccount(db, appId, userId)).id,
  lock: lockWallet,
  grant: paidGrantStatements,
  reverse: paidReversalStatements,
  endPeriod: revokePaidPeriodStatements,
  freeze: freezePaidLotStatements,
  hold: holdPaidLotsStatements,
  lot: getPaidLot,
};
