import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { desktopEnv, sandboxEnv, SandboxProcesses, serveVars } from "./sandbox-runtime.ts";

test("Worker đọc lại biến qua FIFO riêng, không để lại tệp chứa token khi bị dừng", { timeout: 5000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-vars-test-"));
  const stop = new AbortController();
  const file = join(dir, ".dev.vars");
  const contents = "KEY=example\n";
  const serving = serveVars(dir, contents, stop.signal);
  try {
    assert(statSync(file).isFIFO());
    assert.equal(statSync(file).mode & 0o077, 0);
    assert.equal(await readFile(file, "utf8"), contents);
    assert.equal(await readFile(file, "utf8"), contents);
    assert.equal(statSync(file).size, 0);
  } finally {
    stop.abort();
    await serving;
    rmSync(dir, { recursive: true, force: true });
  }
});

const source = {
  HOME: "/developer",
  API_PORT: "9000",
  DEV_PORT_OFFSET: "42",
  DEV_STATE_DIR: "/old-worker",
  CLOUDFLARE_DEV_REGISTRY_PATH: "/old-registry",
  RUNE_PREFS_DIR: "/old-prefs",
  RUNE_DEV_STATE_FILE: "state",
  EMOTION_STUDIO_API: "https://api.emotionstudio.dev",
  EMOTION_STUDIO_LIBRARY: "/original",
  EMOTION_STUDIO_AI_FIXTURE: "pro",
  EMOTION_STUDIO_JOINED_TEST: "1",
  POLAR_ACCESS_TOKEN: "test-only",
  POLAR_WEBHOOK_SECRET: "test-only",
  EMOTION_POLAR_SANDBOX_TOKEN: "test-only",
  CLOUDFLARE_API_TOKEN: "test-only",
};

test("đặt cổng cố định và registry riêng, không truyền cấu hình thật cho các dịch vụ con", () => {
  const api = sandboxEnv("/private", source);
  assert.equal(api.DEV_PORT_OFFSET, "300");
  assert.equal(api.API_PORT, "8787");
  assert.equal(api.DEV_STATE_DIR, "/private/worker");
  assert.equal(api.CLOUDFLARE_DEV_REGISTRY_PATH, "/private/registry");
  assert.equal(api.EMOTION_STUDIO_POLAR_SANDBOX, "1");
  assert.ok(!Object.values(api).includes("test-only"));
  assert.equal(source.EMOTION_STUDIO_API, "https://api.emotionstudio.dev");
});

test("khởi động lại sau Ctrl+C dùng cùng D1 nhưng không đọc danh bạ Worker cũ", () => {
  const first = sandboxEnv("/private", source, "/session-a");
  const next = sandboxEnv("/private", source, "/session-b");
  assert.equal(first.DEV_STATE_DIR, next.DEV_STATE_DIR);
  assert.notEqual(first.CLOUDFLARE_DEV_REGISTRY_PATH, next.CLOUDFLARE_DEV_REGISTRY_PATH);
});

test("app thử dùng HOME, dự án, thiết lập và API riêng nhưng vẫn dùng được Rust của máy", () => {
  const app = desktopEnv("/private", source);
  assert.equal(app.HOME, "/private/desktop");
  assert.equal(app.CARGO_HOME, "/developer/.cargo");
  assert.equal(app.RUSTUP_HOME, "/developer/.rustup");
  assert.equal(app.RUNE_PREFS_DIR, "/private/desktop/prefs");
  assert.equal(app.EMOTION_STUDIO_LIBRARY, "/private/desktop/projects");
  assert.equal(app.EMOTION_STUDIO_API, "http://localhost:9087");
  assert.equal(app.EMOTION_STUDIO_AI_FIXTURE, undefined);
  assert.equal(app.EMOTION_STUDIO_JOINED_TEST, undefined);
  assert.equal(app.RUNE_DEV_STATE_FILE, undefined);
  assert.ok(!Object.values(app).includes("test-only"));
});

test("Sandbox dùng cache và khóa Vite riêng để không chặn pnpm dev hay pnpm smoke", () => {
  function vite(env: NodeJS.ProcessEnv) {
    const script = 'import { sandboxVite } from "./config/dev.ts"; process.stdout.write(JSON.stringify(sandboxVite))';
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" }));
  }
  assert.deepEqual(vite({}), {});
  assert.deepEqual(vite(sandboxEnv("/private", source)), { cacheDir: "node_modules/.vite-polar-sandbox" });
});

test("Ctrl+C trong lúc chuẩn bị dừng cả lệnh con và không cho chạy tiếp", { timeout: 8000 }, async () => {
  const group = new SandboxProcesses();
  const task = group.run(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {});
  const closed = assert.rejects(task);
  await delay(30);
  group.interrupt();
  assert.deepEqual(await group.done, { name: "interrupt", ok: true });
  await group.close();
  await closed;
  await assert.rejects(group.run(process.execPath, ["--version"], {}));
});

test("listener thoát giữa chừng thì dừng phiên, kể cả khi mã thoát là 0", { timeout: 8000 }, async () => {
  const group = new SandboxProcesses();
  group.start("listener", process.execPath, ["-e", "process.exit(0)"], { env: {} });
  assert.deepEqual(await group.done, { name: "listener", ok: false });
  assert.ok(group.signal.aborted);
  await group.close();
});
