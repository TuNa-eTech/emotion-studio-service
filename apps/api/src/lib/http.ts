import { type AdminIdentity, ApiError } from "@app-hub/contracts";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { z } from "zod";
import { createDb, type Db } from "../db/client.ts";
import { AppError, handleError, handleNotFound } from "./errors.ts";

export interface AppEnv {
  Bindings: Env;
  Variables: { db: Db; admin: AdminIdentity };
}

/** Router có sẵn: kiểm tra đầu vào bằng Zod và trả lỗi theo một dạng chung. */
export function createRouter() {
  return new OpenAPIHono<AppEnv>({
    defaultHook: (result) => {
      if (result.success) return;
      const issue = result.error.issues[0];
      const field = issue?.path.join(".");
      throw new AppError("bad_request", field ? `${field}: ${issue?.message}` : (issue?.message ?? "Dữ liệu không hợp lệ"));
    },
  });
}

/** Router gốc: thêm kết nối database và xử lý lỗi. */
export function createRootRouter() {
  const app = createRouter();
  app.onError(handleError);
  app.notFound(handleNotFound);
  app.use(async (c, next) => {
    c.set("db", createDb(c.env.DB));
    await next();
  });
  return app;
}

/** Mô tả thân yêu cầu JSON. `required` để yêu cầu sai Content-Type bị từ chối thay vì bỏ qua kiểm tra. */
export const jsonBody = <T extends z.ZodType>(schema: T) => ({
  required: true as const,
  content: { "application/json": { schema } },
});

export const jsonResponse = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export const errorResponses = {
  default: jsonResponse(ApiError, "Lỗi"),
};
