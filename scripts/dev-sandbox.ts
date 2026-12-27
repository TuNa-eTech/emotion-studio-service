/** Bộ chạy dành riêng cho cargo xtask dev-sandbox. Không gọi deploy hoặc seed. */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { environmentFor } from "../config/environments.ts";
import { APP, createHub, TESTER } from "./lib/hub.ts";
import { isListenerReady, preparePolar, type PreparedPolar } from "./lib/polar-sandbox.ts";
import { ensureSandboxOffer } from "./lib/sandbox-offers.ts";
import { api, checkPorts, cms, desktopEnv, landing, SandboxProcesses, sandboxEnv, waitFor } from "./lib/sandbox-runtime.ts";
import { root } from "./lib/servers.ts";

const [mode, app, ...extra] = process.argv.slice(2);
const check = mode === "--check";

async function local(url: string) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(4000) }).catch(() => undefined);
  return response?.ok ? response : undefined;
}

// Chỉ chạy trong D1 dùng một lần. Không tạo checkout, tài khoản Polar hay quyền Pro.
async function checkLogin() {
  const hub = createHub({ ...environmentFor("development"), apiOrigin: api, siteOrigin: landing, cmsOrigin: cms });
  try {
    const token = await hub.signIn(TESTER);
    const client_id = APP;
    const code = await hub.auth<{ device_code: string; user_code: string; verification_uri_complete: string }>("/device/code", {
      client_id,
    });
    if (!code.verification_uri_complete.startsWith(`${landing}/device?`)) throw new Error();
    await hub.api(`/auth/device?user_code=${encodeURIComponent(code.user_code)}`, token);
    await hub.auth("/device/approve", { userCode: code.user_code }, token);
    const { access_token } = await hub.auth<{ access_token: string }>("/device/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id,
    });
    const base = `/v1/me/apps/${APP}`;
    const wallet = await hub.api<{ plan: string; availableCredits: number }>(`${base}/ai/access`, access_token);
    const offer = await hub.api<{ enabled: boolean; currency: string }>(`${base}/billing/offers`, access_token);
    if (wallet.plan !== "free" || wallet.availableCredits !== 0 || !offer.enabled || offer.currency !== "usd") throw new Error();
  } catch {
    throw new Error("Không xác nhận được đăng nhập thiết bị, ví Free và quyền mua bằng USD qua API local.");
  }
  console.log("Đăng nhập thiết bị đã đạt. Tài khoản Free có 0 credit và được phép mua Pro trong Sandbox.");
}

async function startListener(group: SandboxProcesses, polar: PreparedPolar) {
  let connected = false;
  let buffer = "";
  group.start("Polar CLI", polar.command, polar.args, {
    env: polar.env,
    stdout(data) {
      if (connected) return;
      buffer = (buffer + data).slice(-65536);
      if (isListenerReady(buffer, polar.webhookSecret)) {
        buffer = "";
        connected = true;
      }
    },
  });
  await waitFor("webhook Polar Sandbox", async () => connected, group.signal);
  // Kiểm tra Worker đã nạp đúng khóa của listener. Loại sự kiện thử không ghi vào sổ.
  const id = `msg_${randomUUID()}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const body = JSON.stringify({ type: "sandbox.ping", timestamp: new Date().toISOString(), data: {} });
  const mac = createHmac("sha256", polar.webhookSecret).update(`${id}.${timestamp}.${body}`).digest("base64");
  const status = await fetch(`${api}/v1/webhooks/polar`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([group.signal, AbortSignal.timeout(5000)]),
    headers: {
      "Content-Type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${mac}`,
    },
    body,
  }).then((response) => response.status, () => 0);
  if (status !== 202) throw new Error("Worker local không nhận webhook thử đã ký bằng khóa Polar Sandbox.");
  console.log("Worker local đã nhận webhook thử có chữ ký của Sandbox.");
}

async function privateVars(dir: string, polar: PreparedPolar) {
  const key = join(dir, "auth.key");
  if (!existsSync(key)) await writeFile(key, randomBytes(36).toString("hex"), { mode: 0o600, flag: "wx" });
  const values = {
    BETTER_AUTH_SECRET: await readFile(key, "utf8"),
    POLAR_ACCESS_TOKEN: polar.token,
    POLAR_WEBHOOK_SECRET: polar.webhookSecret,
  };
  return Object.entries(values)
    .map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    .join("\n");
}

async function launch(group: SandboxProcesses, dir: string, vars: string) {
  // D1 được giữ lại, còn địa chỉ tiến trình Worker chỉ có giá trị trong phiên hiện tại.
  const env = sandboxEnv(dir, process.env, vars);
  const { polar } = environmentFor("development");
  if (polar.environment !== "sandbox" || !polar.enabled) throw new Error("Cấu hình development phải bật Polar Sandbox.");
  console.log("Đang kiểm tra Polar Sandbox và quyền đọc sản phẩm…");
  const prepared = await preparePolar(polar.organizationId, group.run, group.signal);
  group.signal.throwIfAborted();
  console.log("Đang chuẩn bị D1 riêng và các dịch vụ localhost…");
  try {
    await group.run("pnpm", ["db:migrate", "--mode", "development"], env);
  } catch {
    throw new Error("Không thể migrate D1 local. Kiểm tra pnpm install và phiên bản Node trong emotion-studio-service.");
  }
  await checkPorts();
  group.provideVars(vars, await privateVars(dir, prepared));
  group.start("API", "pnpm", ["dev:api"], { env: { ...env, EMOTION_SANDBOX_ENV_DIR: vars } });
  await waitFor("API local", async () => !!(await local(`${api}/health`)), group.signal);
  const info = (await (await local(`${api}/openapi.json`))?.json()) as { servers?: { url?: string }[] } | undefined;
  if (info?.servers?.[0]?.url !== api) throw new Error("Địa chỉ API không khớp với Sandbox.");
  group.start("CMS", "pnpm", ["dev:cms"], { env });
  await waitFor("CMS local", async () => !!(await local(`${cms}/api/me`)), group.signal);
  console.log("Đang kết nối webhook và đối chiếu giá với Polar Sandbox…");
  await startListener(group, prepared);
  await ensureSandboxOffer(group.signal);
  group.start("Landing", "pnpm", ["dev:landing"], { env });
  await waitFor(
    "trang đăng nhập",
    async () => {
      const html = await (await local(`${landing}/device`))?.text();
      return !!html?.includes(`data-api="${api}"`) && html.includes("Polar Sandbox") && !html.includes("data-firebase=");
    },
    group.signal,
  );
  console.log(`Polar Sandbox sẵn sàng. API ${api} | CMS ${cms}/apps/emotion-studio/billing | Đăng nhập ${landing}/device`);
  if (check) return checkLogin();
  console.log("Dùng email thử của bạn, mã 000000 và thẻ thử. Ctrl+C để dừng toàn bộ phiên.");
  const editor = desktopEnv(dir, process.env);
  await mkdir(editor.HOME!, { recursive: true, mode: 0o700 });
  // Rune dev tách app thành nhóm khác. Chạy bản debug trực tiếp để dừng cùng phiên.
  group.start("Emotion Studio", "cargo", ["run", "--locked", "-p", "emotion-studio"], { cwd: app, env: editor, interactive: true });
  await group.done;
}

async function main() {
  if (
    extra.length ||
    (check ? app !== undefined : mode !== "--desktop" || !app || !isAbsolute(app) || !existsSync(join(app, "Cargo.toml")))
  ) {
    throw new Error("Chạy cargo xtask dev-sandbox [--check] trong repo desktop.");
  }
  if (!existsSync(join(root, "apps/api/node_modules/cf")))
    throw new Error("Chạy pnpm install --frozen-lockfile trong emotion-studio-service trước.");
  await checkPorts();
  const dir = check
    ? await mkdtemp(join(tmpdir(), "emotion-check-"))
    : join(homedir(), "Library/Application Support/Emotion Studio Polar Sandbox");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const vars = await mkdtemp(join(tmpdir(), "emotion-vars-"));
  const group = new SandboxProcesses();
  group.signal.addEventListener("abort", () => rmSync(vars, { force: true, recursive: true }), { once: true });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const sig of signals) process.on(sig, group.interrupt);
  const task = launch(group, dir, vars);
  try {
    await Promise.race([task, group.done]);
    if (group.signal.aborted) {
      const exit = await group.done;
      if (!exit.ok) throw new Error(`${exit.name} đã dừng. Kiểm tra phụ thuộc, cổng và phiên Polar CLI Sandbox.`);
    }
  } finally {
    try {
      await group.close();
      await task.catch(() => {});
    } finally {
      await rm(vars, { recursive: true, force: true });
      if (check) await rm(dir, { recursive: true, force: true });
      for (const sig of signals) process.off(sig, group.interrupt);
    }
  }
}

main().catch((error: unknown) => {
  console.error("Không khởi động được Polar Sandbox.", error instanceof Error ? error.message : "Kiểm tra cấu hình local.");
  process.exitCode = 1;
});
