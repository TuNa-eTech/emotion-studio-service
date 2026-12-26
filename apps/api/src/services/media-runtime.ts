import type { MediaOutcome } from "../db/schema/media.ts";
import type { Db } from "../db/client.ts";
import { AppError } from "../lib/errors.ts";
import { getEntitlement } from "./licenses.ts";

export type Owner = { appId: string; userId: string };
export type MediaSettlement = {
  jobId: string;
  outcome: MediaOutcome;
  resultKey?: string;
  units?: number;
  providerRequestId?: string;
};
type Connection = { appId: string; provider: string; providerAccountId: string };

export interface MediaRuntime {
  requireAiAccess(db: Db, appId: string, userId: string, env: Env): Promise<unknown>;
  requireStudioRole(env: Env, email: string, appId: string, role: "view" | "publish"): void;
  canSubmit(env: Env, db: Db, input: Connection & { model: string; capability: string }): Promise<boolean>;
  loadCredential(env: Env, db: Db, input: Connection & { credentialVersion?: string }): Promise<string>;
  settleManagedJob(db: Db, input: MediaSettlement): Promise<boolean>;
}

// Điểm nối với dịch vụ quyền, cấu hình và quyết toán. Khi chưa liên kết, chỉ cho
// thử tải tệp ở máy cục bộ và tuyệt đối không gọi dịch vụ hay đổi số dư.
export const mediaRuntime: MediaRuntime = {
  async requireAiAccess(db, appId, userId, env) {
    if (env.ENVIRONMENT !== "development" && env.ENVIRONMENT !== "test") {
      throw new AppError("forbidden", "Chưa liên kết quyền tải tư liệu");
    }
    const entitlement = await getEntitlement(db, appId, userId);
    if (!entitlement.active || entitlement.plan !== "pro") throw new AppError("forbidden", "Cần quyền sử dụng AI");
  },
  requireStudioRole(env) {
    if (env.ENVIRONMENT === "production" || env.ENVIRONMENT === "staging") {
      throw new AppError("forbidden", "Chưa cấp quyền quản trị AI");
    }
  },
  canSubmit: async () => false,
  async loadCredential() {
    throw new Error("Chưa liên kết kho khóa");
  },
  async settleManagedJob() {
    throw new Error("Chưa liên kết dịch vụ quyết toán");
  },
};
