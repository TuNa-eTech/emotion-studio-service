import { requireStudioRole } from "../../auth/studio.ts";
import { AdminIdentity, CreateLicense, Id, License, Slug, UpdateLicense, User } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { createLicense, listLicenses, listUsers, updateLicense } from "../../services/licenses.ts";

const params = z.object({ app: Slug });

export const accountRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/me",
      responses: { 200: jsonResponse(AdminIdentity, "Nhân sự đang đăng nhập"), ...errorResponses },
    }),
    (c) => c.json(c.var.admin, 200),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/users",
      responses: { 200: jsonResponse(z.array(User), "200 tài khoản mới nhất"), ...errorResponses },
    }),
    async (c) => c.json(await listUsers(c.var.db), 200),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/licenses",
      request: { params },
      responses: { 200: jsonResponse(z.array(License), "200 license mới nhất"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await listLicenses(c.var.db, app.id), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/licenses",
      request: { params, body: jsonBody(CreateLicense) },
      responses: { 201: jsonResponse(License, "Đã cấp"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      requireStudioRole(c.env, c.var.admin.email, app.id, "review");
      return c.json(await createLicense(c.var.db, app.id, c.req.valid("json")), 201);
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}/licenses/{id}",
      request: { params: params.extend({ id: Id }), body: jsonBody(UpdateLicense) },
      responses: { 200: jsonResponse(License, "Đã lưu"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      requireStudioRole(c.env, c.var.admin.email, app.id, "review");
      return c.json(await updateLicense(c.var.db, app.id, id, c.req.valid("json")), 200);
    },
  );
