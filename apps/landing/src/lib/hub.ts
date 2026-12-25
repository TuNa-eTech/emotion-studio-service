import type { Platform } from "@app-hub/contracts";
import { environmentFor } from "../../../../config/environments.ts";

/** Landing này dành cho một app. Thêm app khác thì tạo landing riêng với slug khác. */
export const APP_SLUG = "emotion-studio";

export const { apiOrigin } = environmentFor(import.meta.env.MODE);

export const PLATFORM_NAMES: Record<Platform, string> = {
  "macos-arm64": "macOS, chip Apple",
  "macos-x64": "macOS, chip Intel",
  "windows-x64": "Windows",
  "linux-x64": "Linux",
};

/** Luôn trỏ tới bản mới nhất, nên ra bản mới không cần build lại landing. */
export const downloadUrl = (platform: Platform) => `${apiOrigin}/v1/apps/${APP_SLUG}/download/${platform}`;

const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "long", timeZone: "Asia/Ho_Chi_Minh" });
export const formatDate = (value: string) => date.format(new Date(value));
