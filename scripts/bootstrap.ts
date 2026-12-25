/** `pnpm bootstrap`: đưa một bản checkout mới tới chỗ chạy được `pnpm dev`. Chạy lại nhiều lần không sao. */
import { execFileSync } from "node:child_process";
import { ensureDevVars, root } from "./lib/servers.ts";

const step = (label: string, args: string[]) => {
  console.log(`\n> ${label}`);
  execFileSync("pnpm", args, { cwd: root, stdio: "inherit" });
};

step("Cài thư viện", ["install", "--frozen-lockfile"]);

ensureDevVars();

step("Tạo bảng trong database local", ["--silent", "db:migrate"]);
step("Nạp dữ liệu mẫu", ["--silent", "db:seed"]);
console.log("\nXong. Chạy `pnpm dev` để bật cả ba app.");
