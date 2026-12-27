import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { root } from "./servers.ts";

export const api = "http://localhost:9087";
export const cms = "http://localhost:5473";
export const landing = "http://localhost:4621";

// Plugin Cloudflare đọc được FIFO. Không ghi token xuống đĩa dù terminal bị đóng
// trước khi tiến trình giám sát dọn xong. Vite có thể đọc lại khi khởi động lại.
export async function serveVars(dir: string, contents: string, signal: AbortSignal) {
  const path = join(dir, ".dev.vars");
  signal.throwIfAborted();
  execFileSync("mkfifo", ["-m", "600", path]);
  try {
    while (!signal.aborted) {
      try {
        const fd = openSync(path, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          if (!fstatSync(fd).isFIFO()) throw new Error("Đường dẫn biến tạm không còn là FIFO.");
          writeFileSync(fd, contents);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        // Chưa có tiến trình đọc. Không chờ đồng bộ vì phải xử lý được Ctrl+C.
        if ((error as NodeJS.ErrnoException).code !== "ENXIO") throw error;
      }
      await delay(250, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    rmSync(path, { force: true });
  }
}

export function sandboxEnv(dir: string, source: NodeJS.ProcessEnv, session = dir): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (!/^(?:EMOTION_|POLAR_|CLOUDFLARE_|CF_|AI_|BETTER_AUTH_|RUNE_|NODE_ENV$|VITE_)/i.test(key)) env[key] = value;
  }
  return {
    ...env,
    NODE_ENV: "development",
    EMOTION_STUDIO_POLAR_SANDBOX: "1",
    DEV_STATE_DIR: join(dir, "worker"),
    CLOUDFLARE_DEV_REGISTRY_PATH: join(session, "registry"),
    DEV_PORT_OFFSET: "300",
    API_PORT: "8787",
    CMS_PORT: "5173",
    LANDING_PORT: "4321",
    API_INSPECTOR_PORT: "9229",
    CMS_INSPECTOR_PORT: "9230",
  };
}

export function desktopEnv(dir: string, source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const base = source.HOME;
  if (!base) throw new Error("Cần HOME để tìm công cụ Rust.");
  const home = join(dir, "desktop");
  return {
    ...sandboxEnv(dir, source),
    HOME: home,
    LOCALAPPDATA: home,
    XDG_DATA_HOME: join(home, "data"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_CACHE_HOME: join(home, "cache"),
    RUNE_PREFS_DIR: join(home, "prefs"),
    EMOTION_STUDIO_LIBRARY: join(home, "projects"),
    EMOTION_STUDIO_API: api,
    CARGO_HOME: source.CARGO_HOME || join(base, ".cargo"),
    RUSTUP_HOME: source.RUSTUP_HOME || join(base, ".rustup"),
  };
}

// Không dùng lại dịch vụ có sẵn. Có thể đó là API của một checkout khác.
export async function checkPorts(): Promise<void> {
  for (const port of [9087, 5473, 4621, 9529, 9530]) {
    for (const host of ["127.0.0.1", "::1"]) {
      await new Promise<void>((resolve, reject) => {
        const server = createServer();
        server.once("error", (e: NodeJS.ErrnoException) => {
          if (host === "::1" && (e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT")) resolve();
          else reject(new Error(`Cổng ${port} không khả dụng. Hãy dừng phiên sandbox cũ rồi thử lại.`));
        });
        server.listen({ host, port, exclusive: true }, () => server.close(() => resolve()));
      });
    }
  }
}

export async function waitFor(name: string, ready: () => Promise<boolean>, signal: AbortSignal) {
  const until = Date.now() + 60_000;
  while (!signal.aborted) {
    if (await ready()) return;
    if (Date.now() >= until) throw new Error(`Quá thời gian chờ ${name}. Kiểm tra cổng và kết nối mạng.`);
    await delay(250, undefined, { signal });
  }
  signal.throwIfAborted();
}

type Exit = { name: string; ok: boolean };
type Options = { env: NodeJS.ProcessEnv; cwd?: string; stdout?: (data: string) => void; interactive?: boolean };

function signalGroup(pid: number, signal: NodeJS.Signals | 0) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ESRCH") return false;
    // Trên macOS nhóm vừa nhận TERM có thể còn zombie và trả EPERM cho kill(0).
    if (code === "EPERM") return true;
    throw error;
  }
}

// Mỗi nhóm riêng gồm cả tiến trình con của pnpm, npx và Rune.
// Không đưa log API, CLI hoặc địa chỉ checkout vào terminal của desktop.
export class SandboxProcesses {
  private groups = new Set<number>();
  private abort = new AbortController();
  private stopped = Promise.withResolvers<Exit>();
  readonly signal = this.abort.signal;
  readonly done = this.stopped.promise;
  private vars?: Promise<void>;

  provideVars(dir: string, contents: string) {
    this.vars = serveVars(dir, contents, this.signal).catch(() => this.finish("FIFO của API", false));
  }

  interrupt = () => this.finish("interrupt", true);

  private finish(name: string, ok: boolean) {
    this.abort.abort();
    this.stopped.resolve({ name, ok });
  }

  private spawn(command: string, args: string[], opts: Options): ChildProcess {
    this.signal.throwIfAborted();
    const child = spawn(command, args, {
      cwd: opts.cwd ?? root,
      env: opts.env,
      detached: true,
      stdio: opts.interactive ? "inherit" : ["ignore", opts.stdout ? "pipe" : "ignore", "ignore"],
    });
    if (child.pid) this.groups.add(child.pid);
    if (opts.stdout) child.stdout?.setEncoding("utf8").on("data", opts.stdout);
    return child;
  }

  // Theo dõi cả lệnh chuẩn bị ngắn hạn để Ctrl+C dừng được con của pnpm và npx.
  run = async (command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> => {
    let output = "";
    const child = this.spawn(command, args, {
      env,
      stdout: (data) => {
        output = (output + data).slice(-1_048_576);
      },
    });
    const timeout = setTimeout(() => this.finish(command, false), 120_000);
    try {
      return await new Promise<string>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => {
          if (child.pid && !this.signal.aborted) this.groups.delete(child.pid);
          if (code === 0) resolve(output);
          else reject(new Error(`Lệnh ${command} không thành công.`));
        });
      });
    } finally {
      clearTimeout(timeout);
    }
  };

  start(name: string, command: string, args: string[], opts: Options): void {
    const child = this.spawn(command, args, opts);
    child.once("error", () => this.finish(name, false));
    child.once("exit", (code) => this.finish(name, !!opts.interactive && code === 0));
  }

  async close() {
    this.abort.abort();
    const groups = [...this.groups].reverse();
    for (const pid of groups) signalGroup(pid, "SIGTERM");
    await this.vars;
    const until = Date.now() + 3000;
    while (groups.some((pid) => signalGroup(pid, 0)) && Date.now() < until) await delay(60);
    for (const pid of groups) signalGroup(pid, "SIGKILL");
    this.groups.clear();
  }
}
