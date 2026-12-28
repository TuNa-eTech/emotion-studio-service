import type { ApiError, ErrorCode } from "@app-hub/contracts";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

const STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  invalid_state: 422,
  insufficient_credit: 402,
  plan_required: 403,
  trial_disabled: 403,
  trial_quota_exhausted: 429,
  rate_limited: 429,
  request_key_conflict: 409,
  quote_expired: 409,
  unsupported_options: 422,
  invalid_asset: 422,
  turn_closed: 422,
  turn_budget_exhausted: 402,
  service_paused: 503,
  internal: 500,
} as const satisfies Record<ErrorCode, number>;

/** Lỗi có chủ đích, được phép hiện cho người gọi. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: Omit<ApiError["error"], "code" | "message"> = {},
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError("not_found", `Không tìm thấy ${what}`);

const body = (code: ErrorCode, message: string): ApiError => ({ error: { code, message } });

export function handleError(error: Error, c: Context): Response {
  if (error instanceof AppError)
    return c.json({ error: { code: error.code, message: error.message, ...error.details } }, STATUS[error.code]);
  if (error instanceof HTTPException && error.status < 500) {
    return c.json(body("bad_request", error.message || "Yêu cầu không hợp lệ"), 400);
  }
  // Drizzle và lỗi liên kết có thể chứa tham số, thông tin đăng nhập hoặc nội dung riêng tư.
  console.error({ message: "unhandled error", method: c.req.method, incident: crypto.randomUUID() });
  return c.json(body("internal", "Máy chủ gặp lỗi"), 500);
}

export function handleNotFound(c: Context): Response {
  return c.json(body("not_found", "Không có đường dẫn này"), 404);
}

/** D1 báo vi phạm ràng buộc bằng chuỗi; Drizzle bọc lỗi gốc trong `cause`. */
function violates(error: unknown, constraint: string): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current.message.includes(`${constraint} constraint failed`)) return true;
  }
  return false;
}

export const isUniqueViolation = (error: unknown) => violates(error, "UNIQUE");
export const isCheckViolation = (error: unknown) => violates(error, "CHECK");

/** Đổi lỗi trùng khóa thành 409 với thông báo dễ hiểu. */
export async function orConflict<T>(query: Promise<T>, message: string): Promise<T> {
  try {
    return await query;
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("conflict", message);
    throw error;
  }
}
