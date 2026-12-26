import { z } from "zod";

export const Id = z.uuid();
export const Timestamp = z.iso.datetime();
export const Slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Chỉ dùng chữ thường không dấu, số và dấu gạch ngang");

/** Nội dung soạn trong CMS chỉ ra ngoài khi đã "published". */
export const PublishStatus = z.enum(["draft", "published"]);
export type PublishStatus = z.infer<typeof PublishStatus>;

export const ErrorCode = z.enum([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_state",
  "insufficient_credit",
  "plan_required",
  "request_key_conflict",
  "rate_limited",
  "service_paused",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Mọi lỗi của API đều có dạng này. Client dựa vào `code`, không dựa vào `message`. */
export const ApiError = z
  .object({ error: z.object({ code: ErrorCode, message: z.string() }) })
  .meta({ id: "ApiError" });
export type ApiError = z.infer<typeof ApiError>;
