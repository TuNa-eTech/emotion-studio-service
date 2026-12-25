import { ApiError } from "@app-hub/contracts";
import { z } from "zod";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function send(method: string, path: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(`/api${path}`, {
    ...init,
    method,
    // Hết phiên, Access chuyển hướng sang trang đăng nhập ở tên miền khác; không đi theo để còn nhận ra.
    redirect: "manual",
  });
  if (response.type === "opaqueredirect") {
    throw new ApiRequestError(401, "Phiên đăng nhập đã hết. Hãy tải lại trang.");
  }
  if (response.status === 204) return undefined;
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ApiError.safeParse(body);
    throw new ApiRequestError(
      response.status,
      parsed.success ? parsed.data.error.message : `Máy chủ trả lỗi ${response.status}`,
    );
  }
  return body;
}

/** Gọi API quản trị và kiểm tra dữ liệu trả về bằng đúng schema mà API dùng. */
export async function request<T extends z.ZodType>(
  schema: T,
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  body?: unknown,
): Promise<z.infer<T>> {
  const init: RequestInit =
    body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
  return schema.parse(await send(method, path, init));
}

export async function sendPart<T extends z.ZodType>(schema: T, path: string, body: Blob): Promise<z.infer<T>> {
  return schema.parse(await send("PUT", path, { body }));
}

export async function remove(path: string): Promise<void> {
  await send("DELETE", path, {});
}
