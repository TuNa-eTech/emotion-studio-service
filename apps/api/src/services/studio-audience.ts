import { StudioAudience, type StudioCatalog } from "@app-hub/contracts";
import type { Db } from "../db/client.ts";
import { AppError } from "../lib/errors.ts";
import { currentVersion, published } from "./studio-versions.ts";

// Bản cũ chưa có trường audience. Dữ liệu sai định dạng không được mở cho tất cả.
export function inAudience(catalog: Pick<StudioCatalog,"audience">, userId: string) {
  if (catalog.audience === undefined) return true;
  const result = StudioAudience.safeParse(catalog.audience);
  return result.success && (result.data.mode === "all" || result.data.userIds.includes(userId));
}

// Chỉ giới hạn mua mới trong đợt thử. Không cản phục vụ đơn cũ hoặc gia hạn.
export async function audienceGuard(db: Db, appId: string, userId: string) {
  const version = await published(db, appId, "catalog");
  if (version) {
    if (version.settings.scope !== "catalog") return null;
    const catalog = version.settings.value;
    if (!inAudience(catalog, userId) || (catalog.audience?.mode === "selected" && !catalog.enabled)) return null;
  }
  return currentVersion(appId, "catalog", version?.id ?? null);
}

/** Mọi tài khoản đều mua được, không riêng nhóm thử. */
export async function openToAll(db: Db, appId: string) {
  const version = await published(db, appId, "catalog");
  if (!version) return true;
  if (version.settings.scope !== "catalog") return false;
  const { audience } = version.settings.value;
  return audience === undefined || StudioAudience.safeParse(audience).data?.mode === "all";
}

export async function requireAudience(db: Db, appId: string, userId: string) {
  const check = await audienceGuard(db, appId, userId);
  if (!check) throw new AppError("service_paused", "Dịch vụ AI đang tạm dừng");
  return check;
}
