import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

/*
 * Chuẩn bị Polar Sandbox cho môi trường dev ở máy local. Chỉ đọc: không đăng nhập, không tạo token,
 * không ghi file. Lỗi ném ra không kèm output của CLI hay phản hồi của Polar, vì chúng có thể chứa bí mật.
 */
const CLI_VERSION = "3.8.1";
const NPX_ARGS = ["--yes", `--package=@polar-sh/cli@${CLI_VERSION}`, "polar"];
const SANDBOX_API = "https://sandbox-api.polar.sh/v1";
const FORWARD_TO = "9087/v1/webhooks/polar";
const DEV_VARS = fileURLToPath(new URL("../../apps/api/.dev.vars", import.meta.url));

const LOGIN = `npx --yes @polar-sh/cli@${CLI_VERSION} auth login --sandbox`;
const TOKEN_HELP =
  "Tạo token ở https://sandbox.polar.sh/dashboard/emotion-studio/settings (Access Tokens, quyền ghi trong apps/api/.dev.vars.example), " +
  "rồi đặt vào POLAR_ACCESS_TOKEN của apps/api/.dev.vars, hoặc dùng EMOTION_POLAR_SANDBOX_TOKEN hay EMOTION_POLAR_SANDBOX_TOKEN_FILE.";

export interface PreparedPolar {
  /** Token riêng của Worker, không phải phiên đăng nhập của CLI. */
  token: string;
  webhookSecret: string;
  /** Lệnh chạy listener. Token và secret không bao giờ nằm trong `args` hay `env`. */
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface PolarDeps {
  env: NodeJS.ProcessEnv;
  devVarsPath: string;
  /** Trả về stdout, ném lỗi khi lệnh hỏng. */
  run: (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;
  fetch: typeof fetch;
}

export async function preparePolar(organizationId: string, run: PolarDeps["run"], signal: AbortSignal): Promise<PreparedPolar> {
  return preparePolarWith(
    {
      env: process.env,
      devVarsPath: DEV_VARS,
      run,
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }),
    },
    organizationId,
  );
}

/** Tách riêng để test thay được CLI, mạng và biến môi trường. */
export async function preparePolarWith(deps: PolarDeps, organizationId: string): Promise<PreparedPolar> {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(organizationId)) {
    throw new Error("ID tổ chức Polar không hợp lệ. Kiểm tra polar.organizationId trong config/environments.ts.");
  }
  const token = await findToken(deps);
  const env = cliEnv(deps.env);
  const cli = await findCli(deps, env);
  await checkSession(deps, cli, env, organizationId);
  await checkToken(deps, token, organizationId);

  // Dùng ID thay cho slug: tổ chức production có thể trùng slug, còn ID thì chỉ có ở sandbox.
  const org = ["--org", organizationId];
  const webhookSecret = (
    await deps.run(cli.command, [...cli.args, "webhook", "listen", "--print-secret", ...org], env).catch(() => "")
  ).trim();
  if (!/^[\w+/=-]{24,}$/.test(webhookSecret)) {
    throw new Error("Polar CLI không trả về khóa ký webhook của Sandbox. Kiểm tra mạng rồi chạy lại.");
  }
  return {
    token,
    webhookSecret,
    command: cli.command,
    args: [...cli.args, "webhook", "listen", FORWARD_TO, ...org, "--json"],
    env,
  };
}

/**
 * Listener đã nối tới Polar hay chưa, dựa trên toàn bộ stdout tính tới lúc này. Có `--json` thì mỗi
 * sự kiện là một dòng. Dòng "Connected" chứa khóa ký, nên không ghi stdout ra log.
 */
export function isListenerReady(stdout: string, expected: string): boolean {
  return stdout.split("\n").some((line) => {
    try {
      const event = JSON.parse(line) as { _tag?: unknown; secret?: unknown } | null;
      return event?._tag === "Connected" && event.secret === expected;
    } catch {
      return false;
    }
  });
}

async function findToken({ env, devVarsPath }: PolarDeps): Promise<string> {
  // Nguồn đã chỉ định mà hỏng thì dừng, không âm thầm chuyển sang nguồn khác.
  const direct = env["EMOTION_POLAR_SANDBOX_TOKEN"]?.trim();
  if (direct) return validToken(direct, "EMOTION_POLAR_SANDBOX_TOKEN");
  const file = env["EMOTION_POLAR_SANDBOX_TOKEN_FILE"]?.trim();
  if (file) return validToken((await readPrivate(file)).trim(), "EMOTION_POLAR_SANDBOX_TOKEN_FILE");
  const vars = parseEnv(await readText(devVarsPath));
  const saved = vars["POLAR_ACCESS_TOKEN"]?.trim();
  if (!saved) throw new Error(`Chưa có token Polar Sandbox. ${TOKEN_HELP}`);
  return validToken(saved, "POLAR_ACCESS_TOKEN trong apps/api/.dev.vars");
}

function validToken(token: string, source: string): string {
  if (!/^polar_oat_[\w-]+$/.test(token)) {
    throw new Error(`${source} không phải token của tổ chức (polar_oat_...). ${TOKEN_HELP}`);
  }
  return token;
}

async function readText(path: string): Promise<string> {
  const file = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw new Error("Không đọc được apps/api/.dev.vars. Kiểm tra quyền của file.");
  });
  if (!file) return "";
  try {
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

async function readPrivate(path: string): Promise<string> {
  // O_NONBLOCK để FIFO không làm treo lệnh. Kiểm tra trên chính file đã mở nên không bị tráo giữa chừng.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags).catch(() => {
    throw new Error("Không mở được file trong EMOTION_POLAR_SANDBOX_TOKEN_FILE. File phải tồn tại và không phải symlink.");
  });
  try {
    const info = await file.stat();
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
      throw new Error(
        "File trong EMOTION_POLAR_SANDBOX_TOKEN_FILE phải là file của bạn và chỉ bạn đọc được. Chạy `chmod 600` cho file đó.",
      );
    }
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

/** Bỏ mọi biến POLAR_*: token, địa chỉ API hay môi trường của shell có thể đưa CLI sang production. */
function cliEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(source).filter(([name]) => !/^(EMOTION_)?POLAR_/i.test(name));
  return { ...Object.fromEntries(kept), POLAR_ENVIRONMENT: "sandbox", POLAR_CLI_TELEMETRY_OPTOUT: "1" };
}

interface Cli {
  command: string;
  args: string[];
}

async function findCli({ run }: PolarDeps, env: NodeJS.ProcessEnv): Promise<Cli> {
  const matches = ({ command, args }: Cli) =>
    run(command, [...args, "--version"], env).then(
      (version) => version.trim() === `polar v${CLI_VERSION}`,
      () => false,
    );
  const installed: Cli = { command: "polar", args: [] };
  if (await matches(installed)) return installed;
  const pinned: Cli = { command: "npx", args: NPX_ARGS };
  if (await matches(pinned)) return pinned;
  throw new Error(
    `Không chạy được Polar CLI ${CLI_VERSION} qua npx. Kiểm tra mạng, hoặc cài bằng \`npm install -g @polar-sh/cli@${CLI_VERSION}\`.`,
  );
}

async function checkSession({ run }: PolarDeps, cli: Cli, env: NodeJS.ProcessEnv, organizationId: string): Promise<void> {
  let organizations: unknown;
  try {
    organizations = JSON.parse(await run(cli.command, [...cli.args, "auth", "list", "--json"], env));
  } catch {
    throw new Error(`Polar CLI chưa đăng nhập Sandbox hoặc không kết nối được. Chạy \`${LOGIN}\` rồi thử lại.`);
  }
  const found =
    Array.isArray(organizations) && organizations.some((item) => item?.id === organizationId && item?.environment === "sandbox");
  if (!found) {
    throw new Error(
      `Phiên Polar CLI không có tổ chức ${organizationId} ở Sandbox. Production không được dùng ở đây. Chạy \`${LOGIN}\` bằng tài khoản có quyền rồi thử lại.`,
    );
  }
}

/** Token của production hay tổ chức khác không đọc được sản phẩm của tổ chức này trên API Sandbox. */
async function checkToken({ fetch }: PolarDeps, token: string, organizationId: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${SANDBOX_API}/products/?limit=1`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Không kết nối được Polar Sandbox để kiểm tra token. Kiểm tra mạng rồi thử lại.");
  }
  if (response.status === 401)
    throw new Error(`Polar Sandbox từ chối token: đã hết hạn, bị thu hồi hoặc là token production. ${TOKEN_HELP}`);
  if (response.status === 403) throw new Error(`Token Polar Sandbox thiếu quyền products:read. ${TOKEN_HELP}`);
  if (!response.ok) throw new Error(`Polar Sandbox trả về ${response.status} khi kiểm tra token. Thử lại sau.`);

  const body = (await response.json().catch(() => null)) as { items?: { organization_id?: unknown }[] } | null;
  const product = Array.isArray(body?.items) ? body.items[0] : undefined;
  if (!product)
    throw new Error(
      "Chưa xác nhận được token thuộc tổ chức nào vì Sandbox không trả về sản phẩm. Tạo sản phẩm trong Sandbox rồi thử lại.",
    );
  if (product.organization_id !== organizationId) throw new Error(`Token Polar Sandbox thuộc tổ chức khác. ${TOKEN_HELP}`);
}
