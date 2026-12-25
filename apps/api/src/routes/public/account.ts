import { Entitlement, Slug, User } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { requireUser } from "../../auth/user.ts";
import { createRouter, errorResponses, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { getEntitlement } from "../../services/licenses.ts";

/** Dữ liệu riêng của người đang đăng nhập. */
export const accountRoutes = createRouter();

const security = [{ bearer: [] }];

accountRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me",
    tags: ["Tài khoản"],
    summary: "Người đang đăng nhập",
    security,
    responses: { 200: jsonResponse(User, "Người dùng"), ...errorResponses },
  }),
  async (c) => c.json(await requireUser(c.env, c.req.raw.headers), 200, { "Cache-Control": "no-store" }),
);

accountRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/entitlement",
    tags: ["Tài khoản"],
    summary: "Quyền dùng app của người đang đăng nhập",
    security,
    request: { params: z.object({ app: Slug }) },
    responses: { 200: jsonResponse(Entitlement, "Quyền dùng"), ...errorResponses },
  }),
  async (c) => {
    const user = await requireUser(c.env, c.req.raw.headers);
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await getEntitlement(c.var.db, app.id, user.id), 200, { "Cache-Control": "no-store" });
  },
);
