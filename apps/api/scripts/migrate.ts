/**
 * Áp dụng migration D1.
 *
 *   pnpm db:migrate                      database ở máy local
 *   pnpm db:migrate --mode staging       database thật của môi trường đó
 *
 * `cf d1` chỉ nhận ID, nên với môi trường thật script tra ID theo tên trước.
 */
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { devStateDir } from "../../../config/dev.ts";
import { databaseName, environmentFor, LOCAL_DATABASE_ID } from "../../../config/environments.ts";

const { values } = parseArgs({ options: { mode: { type: "string" } } });
const environment = environmentFor(values.mode ?? "development");
const local = environment.name === "development" || environment.name === "test";

const cwd = dirname(import.meta.dirname);

function cf(args: string[], capture = false): string {
  const result = spawnSync("cf", args, {
    cwd,
    encoding: "utf8",
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout ?? "";
}

function remoteDatabaseId(name: string): string {
  // Bộ lọc --name của API khớp cả tên gần giống, nên phải so lại cho đúng.
  const found = JSON.parse(cf(["d1", "list", "--name", name], true)) as { uuid: string; name: string }[];
  const database = found.find((item) => item.name === name);
  if (!database) {
    console.error(`Chưa có database "${name}". Tạo một lần bằng: pnpm --filter @app-hub/api exec cf d1 create --name ${name}`);
    process.exit(1);
  }
  return database.uuid;
}

if (local) {
  cf(["d1", "migrations", "apply", LOCAL_DATABASE_ID, "--local", ...(devStateDir ? ["--persist-to", devStateDir] : [])]);
} else {
  cf(["d1", "migrations", "apply", remoteDatabaseId(databaseName(environment))]);
}
