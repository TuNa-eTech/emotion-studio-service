import { z } from "zod";
import { AppError } from "../lib/errors.ts";

const Role = z.enum(["view", "edit", "secrets", "publish", "review"]);
const Grants = z.record(z.string(), z.record(z.string(), z.array(Role)));

export function requireStudioRole(env: Env, email: string, appId: string, role: z.infer<typeof Role>) {
  if (!env.AI_ADMIN_GRANTS && (env.ENVIRONMENT === "test" || env.ENVIRONMENT === "development")) return;
  try {
    const grants = Grants.parse(JSON.parse(env.AI_ADMIN_GRANTS ?? ""));
    if (grants[email.toLowerCase()]?.[appId]?.includes(role)) return;
  } catch {
    // Thiếu cấu hình hoặc sai định dạng đều từ chối.
  }
  throw new AppError("forbidden", "Bạn chưa có quyền thực hiện thao tác này");
}
