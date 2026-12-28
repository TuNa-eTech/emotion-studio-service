/**
 * `pnpm check`: kiểm tra những phần đã đổi so với origin/main, chỉ in chi tiết khi có lỗi.
 * `pnpm check --all`: kiểm tra tất cả, dùng trong CI.
 */
import { execFile, execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

const root = join(import.meta.dirname, "..");
const exec = promisify(execFile);

async function pnpm(...args: string[]): Promise<void> {
  try {
    await exec("pnpm", args, { cwd: root, env: { ...process.env, NO_COLOR: "1" }, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    throw new Error(stripVTControlCharacters(`${stdout}${stderr}`).trim());
  }
}

/** Thử tạo migration trên một bản sao. Có file mới nghĩa là schema đã đổi mà chưa có migration. */
async function migrationsMatchSchema(): Promise<void> {
  const api = join(root, "apps/api");
  const cache = join(api, "node_modules/.cache");
  mkdirSync(cache, { recursive: true });
  const copy = mkdtempSync(join(cache, "migrations-"));
  try {
    cpSync(join(api, "migrations"), copy, { recursive: true });
    const before = readdirSync(copy).length;
    const out = `./node_modules/.cache/${basename(copy)}`;
    const args = ["--dialect", "sqlite", "--schema", "./src/db/schema/index.ts", "--out", out];
    await pnpm("--filter", "@app-hub/api", "exec", "drizzle-kit", "generate", ...args);
    if (readdirSync(copy).length !== before) throw new Error("Schema đã đổi mà chưa có migration. Chạy `pnpm db:generate`.");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

const shared = ["packages/", "config/"];
const checks = [
  { name: "lint", paths: [""], run: () => pnpm("exec", "oxlint", "--quiet") },
  { name: "scripts: typecheck", paths: ["scripts/", ...shared], run: () => pnpm("exec", "tsc", "-p", ".") },
  {
    name: "scripts: Polar Sandbox",
    paths: ["scripts/", ...shared],
    run: () =>
      pnpm(
        "exec",
        "node",
        "--test",
        "scripts/lib/polar-sandbox.test.ts",
        "scripts/lib/sandbox-offers.test.ts",
        "scripts/lib/sandbox-runtime.test.ts",
      ),
  },
  { name: "contracts: typecheck", paths: ["packages/contracts/"], run: () => pnpm("--filter", "@app-hub/contracts", "typecheck") },
  { name: "api: typecheck", paths: ["apps/api/", ...shared], run: () => pnpm("--filter", "@app-hub/api", "typecheck") },
  { name: "api: test", paths: ["apps/api/", ...shared], run: () => pnpm("--filter", "@app-hub/api", "test") },
  { name: "api: migration khớp schema", paths: ["apps/api/"], run: migrationsMatchSchema },
  { name: "cms: typecheck", paths: ["apps/cms/", ...shared], run: () => pnpm("--filter", "@app-hub/cms", "typecheck") },
  { name: "cms: test", paths: ["apps/cms/", ...shared], run: () => pnpm("--filter", "@app-hub/cms", "test") },
  {
    name: "landing: nhận diện thiết bị",
    paths: ["apps/landing/", "scripts/lib/device-platform.test.ts"],
    run: () => pnpm("exec", "node", "--test", "scripts/lib/device-platform.test.ts"),
  },
  { name: "landing: typecheck", paths: ["apps/landing/", ...shared], run: () => pnpm("--filter", "@app-hub/landing", "typecheck") },
  { name: "landing: test", paths: ["apps/landing/", ...shared], run: () => pnpm("--filter", "@app-hub/landing", "test") },
];

function changedFiles(): string[] {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const base = execFileSync("git", ["merge-base", "HEAD", "origin/main"], { cwd: root, encoding: "utf8" }).trim();
  return [...git("diff", "--name-only", "-z", base), ...git("ls-files", "--others", "--exclude-standard", "-z")];
}

const all = process.argv.includes("--all");
const changed = all ? [] : changedFiles();
// File ở thư mục gốc (thư viện, tsconfig, lint) ảnh hưởng tới mọi phần; tài liệu thì không.
const affectsEverything = all || changed.some((file) => !file.includes("/") && !file.endsWith(".md"));
const selected = checks.filter(
  ({ paths }) => affectsEverything || paths.some((path) => changed.some((file) => file.startsWith(path))),
);

const start = performance.now();
const results = await Promise.all(
  selected.map(async ({ name, run }) => {
    const error = await run().then(
      () => undefined,
      (reason: Error) => reason.message,
    );
    console.log(`${error === undefined ? "✓" : "✗"} ${name}`);
    return { name, error };
  }),
);

const failed = results.filter(({ error }) => error !== undefined);
for (const { name, error } of failed) console.error(`\n--- ${name} ---\n${error}`);
const seconds = ((performance.now() - start) / 1000).toFixed(1);
console.log(`\n${results.length - failed.length}/${results.length} mục đạt, ${seconds}s`);
process.exitCode = failed.length > 0 ? 1 : 0;
