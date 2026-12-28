import type { StudioCatalog } from "@app-hub/contracts";

export function audienceLabel(value: Pick<StudioCatalog, "audience">, scope: "agent" | "catalog") {
  const a = value.audience;
  if (a?.mode !== "selected") return "Tất cả tài khoản đủ điều kiện";
  return a.userIds.length
    ? `Nhóm thử gồm ${a.userIds.length} tài khoản`
    : scope === "agent"
      ? "Nhóm trống, chưa ai được dùng"
      : "Nhóm trống, chặn tạo AI và mua mới";
}
