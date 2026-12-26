/** Kiểm kê bản sao đã ẩn danh qua CMS local. Mỗi lần đọc một trang để có điểm tiếp tục. */
import { parseArgs } from "node:util";
import { Slug, WalletAuditRequest, WalletMigrateRequest, WalletReport } from "@app-hub/contracts";
import { environmentFor } from "../../../config/environments.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    limit: { type: "string" },
    after: { type: "string" },
    apply: { type: "boolean" },
    reason: { type: "string" },
  },
});
const app = Slug.parse(values.app ?? "emotion-studio");
const page = WalletAuditRequest.parse({ limit: Number(values.limit ?? 20), after: values.after });
const body = values.apply ? WalletMigrateRequest.parse({ ...page, apply: true, reason: values.reason }) : page;
const { cmsOrigin } = environmentFor("development");
const target = new URL("/api/apps/" + app + "/ai/wallets/" + (values.apply ? "migrate" : "audit"), cmsOrigin);
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) throw new Error("Chỉ dùng trên bản sao local");
const response = await fetch(target, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  redirect: "error",
});
if (!response.ok) throw new Error("Không kiểm tra được ví, mã HTTP " + response.status);
const report = WalletReport.parse(await response.json());
console.log(JSON.stringify({ app, applied: !!values.apply, ...report }, null, 2));
if (report.exceptions.length) process.exitCode = 2;
