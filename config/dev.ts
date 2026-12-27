import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * Dev server ở máy local. Mỗi bản checkout có danh bạ Worker và dữ liệu riêng, nên CMS không
 * bao giờ nối nhầm sang API của worktree khác. Chạy nhiều bản cùng lúc thì đặt DEV_PORT_OFFSET.
 */
const { env } = process;
const root = `${import.meta.dirname}/..`;

// Chỉ đọc cấu hình local cần thiết, không đưa biến riêng của từng app vào process.env.
function localConfig(directory: string) {
  const read = (name: string) => {
    const path = `${root}/${directory}/${name}`;
    return existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : {};
  };
  return { ...read(".env"), ...read(".env.local") };
}

const shared = localConfig(".");
const api = localConfig("apps/api");
const cms = localConfig("apps/cms");
const landing = localConfig("apps/landing");

const offset = Number(env["DEV_PORT_OFFSET"] ?? shared["DEV_PORT_OFFSET"] ?? 0);
if (!Number.isSafeInteger(offset)) throw new Error("DEV_PORT_OFFSET phải là số nguyên");

function port(config: Record<string, string | undefined>, name: string, fallback: number) {
  const base = Number(env[name] ?? config[name] ?? fallback);
  const value = base + offset;
  if (!Number.isInteger(base) || base < 1 || base > 65535 || value < 1 || value > 65535) {
    throw new Error(`Kiểm tra ${name} và DEV_PORT_OFFSET. Cổng phải nằm trong khoảng 1–65535.`);
  }
  return value;
}

export const devPorts = {
  api: port(api, "API_PORT", 8787),
  cms: port(cms, "CMS_PORT", 5173),
  landing: port(landing, "LANDING_PORT", 4321),
  // Cổng debug phải ghi rõ: để tự chọn thì nhiều dev server lên cùng lúc sẽ tranh nhau 9229.
  apiInspector: port(api, "API_INSPECTOR_PORT", 9229),
  cmsInspector: port(cms, "CMS_INSPECTOR_PORT", 9230),
};

export const landingDevOffline = landing["LANDING_OFFLINE"] === "1";

/** Smoke và Polar Sandbox tách dữ liệu khỏi phiên phát triển thông thường. */
export const devStateDir = env["DEV_STATE_DIR"];

// Vite đặt khóa theo cacheDir và mode, dù hai server đã dùng cổng khác nhau.
export const sandboxVite = env["EMOTION_STUDIO_POLAR_SANDBOX"] === "1" ? { cacheDir: "node_modules/.vite-polar-sandbox" } : {};

/** Gọi trong vite.config.ts, trước khi plugin Cloudflare khởi động. */
export function isolateLocalRegistry(): void {
  env["CLOUDFLARE_DEV_REGISTRY_PATH"] ??= `${devStateDir ?? `${root}/node_modules/.cache`}/dev-registry`;
}
