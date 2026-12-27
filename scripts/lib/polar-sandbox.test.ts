import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { isListenerReady, type PolarDeps, preparePolarWith } from "./polar-sandbox.ts";

const ORG = "11111111-2222-4333-8444-555555555555";
const TOKEN = "polar_oat_fake_for_test";
const SECRET = "fakefakefakefakefakefakefakefake";

let dir = "";
before(async () => void (dir = await mkdtemp(join(tmpdir(), "polar-sandbox-"))));
after(() => rm(dir, { recursive: true, force: true }));

interface Options {
  env?: NodeJS.ProcessEnv;
  devVars?: string;
  installed?: string;
  npx?: boolean;
  organizations?: unknown;
  secret?: string;
  response?: () => Response;
}

const products = (organization_id: string) => () => Response.json({ items: [{ organization_id }] });

function setup(options: Options = {}) {
  const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const requests: { url: string; authorization: string | null }[] = [];
  const deps: PolarDeps = {
    env: { PATH: "/bin", ...(options.env ?? { EMOTION_POLAR_SANDBOX_TOKEN: TOKEN }) },
    devVarsPath: options.devVars ?? join(dir, "missing"),
    run: async (command, args, env) => {
      calls.push({ command, args, env });
      if (command === "polar" && !options.installed) throw new Error("ENOENT");
      if (command === "npx" && options.npx === false) throw new Error("offline");
      if (args.includes("--version")) return `polar v${command === "polar" ? options.installed : "3.8.1"}\n`;
      if (args.includes("list")) {
        if (options.organizations === undefined) return JSON.stringify([{ id: ORG, environment: "sandbox" }]);
        if (options.organizations instanceof Error) throw options.organizations;
        return JSON.stringify(options.organizations);
      }
      return `${options.secret ?? SECRET}\n`;
    },
    fetch: async (input, init) => {
      requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
      return (options.response ?? products(ORG))();
    },
  };
  return { calls, requests, prepare: (organizationId = ORG) => preparePolarWith(deps, organizationId) };
}

/** Lỗi phải đúng ý và không lộ token hay output của CLI. */
async function rejects(options: Options, pattern: RegExp) {
  await assert.rejects(setup(options).prepare(), (error: Error) => {
    assert.match(error.message, pattern);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(error.message, /fake|leaked/);
    return true;
  });
}

test("trả về listener ghim phiên bản, không có bí mật trong args và env", async () => {
  const { prepare, calls, requests } = setup({
    env: {
      EMOTION_POLAR_SANDBOX_TOKEN: TOKEN,
      POLAR_ACCESS_TOKEN: "polar_oat_fake_production",
      POLAR_ENVIRONMENT: "production",
      POLAR_API_URL: "https://api.polar.sh",
    },
  });
  const result = await prepare();
  assert.equal(result.token, TOKEN);
  assert.equal(result.webhookSecret, SECRET);
  assert.equal(result.command, "npx");
  assert.deepEqual(result.args, [
    "--yes",
    "--package=@polar-sh/cli@3.8.1",
    "polar",
    "webhook",
    "listen",
    "9087/v1/webhooks/polar",
    "--org",
    ORG,
    "--json",
  ]);
  const env = { PATH: "/bin", POLAR_ENVIRONMENT: "sandbox", POLAR_CLI_TELEMETRY_OPTOUT: "1" };
  assert.deepEqual(result.env, env);
  for (const call of calls) {
    assert.deepEqual(call.env, env);
    assert.doesNotMatch(call.args.join(" "), /fake/);
  }
  assert.deepEqual(requests, [{ url: "https://sandbox-api.polar.sh/v1/products/?limit=1", authorization: `Bearer ${TOKEN}` }]);
});

test("chỉ dùng CLI đã cài khi đúng phiên bản", async () => {
  assert.equal((await setup({ installed: "3.8.1" }).prepare()).command, "polar");
  assert.equal((await setup({ installed: "3.9.0" }).prepare()).command, "npx");
  await rejects({ npx: false }, /Không chạy được Polar CLI/);
});

test("đọc token từ .dev.vars hoặc file riêng", async () => {
  const devVars = join(dir, "dev.vars");
  await writeFile(devVars, `OTHER=1\nPOLAR_ACCESS_TOKEN="${TOKEN}"\n`);
  assert.equal((await setup({ env: {}, devVars }).prepare()).token, TOKEN);

  const file = join(dir, "token");
  await writeFile(file, `${TOKEN}_file\n`, { mode: 0o600 });
  const env = { EMOTION_POLAR_SANDBOX_TOKEN_FILE: file };
  assert.equal((await setup({ env, devVars }).prepare()).token, `${TOKEN}_file`);

  await symlink(file, join(dir, "link"));
  await rejects({ env: { EMOTION_POLAR_SANDBOX_TOKEN_FILE: join(dir, "link") }, devVars }, /symlink/);
  await chmod(file, 0o644);
  await rejects({ env, devVars }, /chmod 600/);
});

test("thiếu token hoặc sai loại thì dừng trước khi gọi CLI", async () => {
  await rejects({ env: {} }, /Chưa có token Polar Sandbox/);
  await rejects({ env: { EMOTION_POLAR_SANDBOX_TOKEN: "polar_pat_leaked" } }, /không phải token của tổ chức/);
  const { prepare, calls } = setup({ env: {} });
  await assert.rejects(prepare());
  assert.equal(calls.length, 0);
});

test("phiên CLI thiếu, là production hoặc không có tổ chức thì dừng", async () => {
  await rejects({ organizations: new Error("leaked") }, /auth login --sandbox/);
  await rejects({ organizations: [{ id: ORG, environment: "production" }] }, /Production không được dùng/);
  await rejects({ organizations: [{ id: "khac", environment: "sandbox" }] }, /không có tổ chức/);
  await assert.rejects(setup().prepare("emotion-studio"), /ID tổ chức Polar không hợp lệ/);
});

test("token production, thiếu quyền hoặc của tổ chức khác thì dừng", async () => {
  await rejects({ response: () => new Response("leaked", { status: 401 }) }, /token production/);
  await rejects({ response: () => new Response("leaked", { status: 403 }) }, /products:read/);
  await rejects({ response: () => new Response("leaked", { status: 500 }) }, /trả về 500/);
  await rejects({ response: products("khac") }, /thuộc tổ chức khác/);
  await rejects({ response: () => Response.json({ items: [] }) }, /Chưa xác nhận được/);
  await rejects(
    {
      response: () => {
        throw new Error("leaked");
      },
    },
    /Không kết nối được/,
  );
});

test("khóa ký không hợp lệ thì dừng", () => rejects({ secret: "leaked" }, /khóa ký webhook/));

test("nhận ra lúc listener đã nối", () => {
  assert.equal(isListenerReady("", SECRET), false);
  assert.equal(isListenerReady('null\n{"_tag":"TargetDown"}\n{"_tag":"Conn', SECRET), false);
  const message = `warn\n{"secret":"${SECRET}","_tag":"Connected"}\n`;
  assert.equal(isListenerReady(message, SECRET), true);
  assert.equal(isListenerReady(message, "other"), false);
});
