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
  request_key_conflict: 409,
  rate_limited: 429,
  service_paused: 503,
  internal: 500,
} as const satisfies Record<ErrorCode, number>;

/** Lỗi có chủ đích, được phép hiện cho người gọi. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError("not_found", `Không tìm thấy ${what}`);

const body = (code: ErrorCode, message: string): ApiError => ({ error: { code, message } });

export function handleError(error: Error, c: Context): Response {
  if (error instanceof AppError) return c.json(body(error.code, error.message), STATUS[error.code]);
  if (error instanceof HTTPException && error.status < 500) {
    return c.json(body("bad_request", error.message || "Yêu cầu không hợp lệ"), 400);
  }
  // Drizzle bọc lỗi của D1 lại; nguyên nhân thật nằm trong `cause`.
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  console.error({ message: "unhandled error", path: c.req.path, error: error.message, cause, stack: error.stack });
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
