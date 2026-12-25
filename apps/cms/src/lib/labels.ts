import type { Channel, LicenseStatus, Plan, Platform, PostKind } from "@app-hub/contracts";

export const CHANNEL_LABELS: Record<Channel, string> = { stable: "Ổn định", beta: "Beta" };

export const PLATFORM_LABELS: Record<Platform, string> = {
  "macos-arm64": "macOS (Apple silicon)",
  "macos-x64": "macOS (Intel)",
  "windows-x64": "Windows",
  "linux-x64": "Linux",
};

export const POST_KIND_LABELS: Record<PostKind, string> = { blog: "Blog", faq: "Câu hỏi thường gặp" };

export const PLAN_LABELS: Record<Plan, string> = { trial: "Dùng thử", pro: "Pro" };

export const LICENSE_STATUS_LABELS: Record<LicenseStatus, string> = { active: "Đang dùng", revoked: "Đã thu hồi" };
