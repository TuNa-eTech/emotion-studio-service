import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, constants, copyFileSync, existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";

export const root = fileURLToPath(new URL("../..", import.meta.url));

type Env = Record<string, string>;

const exec = promisify(execFile);

// Để Node xử lý kết nối HTTP hết hạn trong lúc chờ build landing.
export async function pnpm(args: string[], env: Env = {}): Promise<void> {
  try {
    await exec("pnpm", args, { cwd: root, env: { ...process.env, ...env }, encoding: "utf8" });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: string; stderr?: string };
    throw new Error(`Lệnh hỏng: pnpm ${args.join(" ")}\n${stdout ?? ""}${stderr ?? ""}`);
  }
}

function copyExample(path: string): void {
  const file = `${root}/${path}`;
  if (!existsSync(file)) copyFileSync(`${file}.example`, file, constants.COPYFILE_EXCL);
}

/** Tạo cấu hình còn thiếu mà không ghi đè giá trị riêng của người phát triển. */
export function ensureLocalEnv(): void {
  for (const path of [".env", "apps/api/.env", "apps/cms/.env", "apps/landing/.env"]) copyExample(path);
  ensureDevVars();
}

/** Smoke test chỉ cần secret của API local. */
export function ensureDevVars(): void {
  const path = "apps/api/.dev.vars";
  copyExample(path);
  // Mỗi máy một khóa. Thiếu nó thì CMS local không lưu được khóa của cổng thanh toán và dịch vụ AI.
  const file = `${root}/${path}`;
  const text = readFileSync(file, "utf8");
  if (!parseEnv(text)["AI_MASTER_KEY"]) {
    appendFileSync(file, `${text.endsWith("\n") ? "" : "\n"}AI_MASTER_KEY=${randomBytes(32).toString("base64")}\n`);
  }
}

export async function isUp(url: string): Promise<boolean> {
  return fetch(url, { signal: AbortSignal.timeout(2000) }).then(
    (response) => response.ok,
    () => false,
  );
}

/** Bật dev server của API và CMS, chạy `task`, rồi luôn tắt cả hai. */
export async function withServers<T>(
  urls: { api: string; cms: string },
  env: Env,
  task: () => Promise<T>,
): Promise<T> {
  const servers = [start("api", env), start("cms", env)];
  try {
    // /api/me đi qua CMS rồi mới tới API, nên nó trả lời nghĩa là hai bên đã nối được với nhau.
    await waitFor(servers, [`${urls.api}/health`, `${urls.cms}/api/me`]);
    return await task();
  } catch (error) {
    for (const { name, log } of servers) console.error(`\n--- ${name}, 40 dòng cuối ---\n${log().split("\n").slice(-40).join("\n")}`);
    throw error;
  } finally {
    await Promise.all(servers.map(({ child }) => stop(child)));
  }
}

interface Server {
  name: string;
  child: ChildProcess;
  log: () => string;
}

function start(name: string, env: Env): Server {
  // `detached` tạo nhóm tiến trình riêng, để tắt được cả vite và workerd bên dưới pnpm.
  const child = spawn("pnpm", ["--filter", `@app-hub/${name}`, "dev"], {
    cwd: root,
    env: { ...process.env, ...env },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const append = (chunk: Buffer) => (output += chunk.toString());
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  return { name, child, log: () => output };
}

async function waitFor(servers: Server[], urls: string[]): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (const url of urls) {
    while (!(await isUp(url))) {
      const dead = servers.find(({ child }) => child.exitCode !== null);
      if (dead) throw new Error(`Dev server ${dead.name} đã dừng. Cổng có đang bị chiếm không?`);
      if (Date.now() > deadline) throw new Error(`Chờ quá 60 giây mà ${url} chưa trả lời`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  process.kill(-child.pid, "SIGTERM");
  await exited;
}
