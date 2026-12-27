import type { Platform } from "@app-hub/contracts";
import type { FirebaseConfig } from "../../../../config/environments.ts";

declare const __APP_HUB_API_ORIGIN__: string;
declare const __APP_HUB_FIREBASE__: FirebaseConfig;

/** Landing này dành cho một app. Thêm app khác thì tạo landing riêng với slug khác. */
export const APP_SLUG = "emotion-studio";

export const apiOrigin = __APP_HUB_API_ORIGIN__;

/** Chưa điền cấu hình thì chỉ còn cách đăng nhập bằng mã qua email. */
export const firebaseConfig = __APP_HUB_FIREBASE__.apiKey ? __APP_HUB_FIREBASE__ : undefined;
export const polarSandbox = apiOrigin === "http://localhost:9087" && !firebaseConfig;

export const PLATFORM_NAMES: Record<Platform, string> = {
  "macos-arm64": "macOS (Apple silicon)",
  "macos-x64": "macOS (Intel)",
  "windows-x64": "Windows (x64)",
  "linux-x64": "Linux (x64)",
};

/** Luôn trỏ tới bản mới nhất, nên ra bản mới không cần build lại landing. */
export const downloadUrl = (platform: Platform) => `${apiOrigin}/v1/apps/${APP_SLUG}/download/${platform}`;

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "Asia/Ho_Chi_Minh" });
export const formatDate = (value: string) => date.format(new Date(value));
