/**
 * Dev server ở máy local. Mỗi bản checkout có danh bạ Worker và dữ liệu riêng, nên CMS không
 * bao giờ nối nhầm sang API của worktree khác. Chạy nhiều bản cùng lúc thì đặt DEV_PORT_OFFSET.
 */
const { env } = process;
const root = `${import.meta.dirname}/..`;

const offset = Number(env["DEV_PORT_OFFSET"] ?? 0);

export const devPorts = {
  api: 8787 + offset,
  cms: 5173 + offset,
  landing: 4321 + offset,
  // Cổng debug phải ghi rõ: để tự chọn thì nhiều dev server lên cùng lúc sẽ tranh nhau 9229.
  apiInspector: 9229 + offset,
  cmsInspector: 9230 + offset,
};

/** Chỉ `pnpm smoke` đặt biến này, để không đụng vào dữ liệu đang phát triển. */
export const devStateDir = env["DEV_STATE_DIR"];

/** Gọi trong vite.config.ts, trước khi plugin Cloudflare khởi động. */
export function isolateLocalRegistry(): void {
  env["CLOUDFLARE_DEV_REGISTRY_PATH"] ??= `${devStateDir ?? `${root}/node_modules/.cache`}/dev-registry`;
}
