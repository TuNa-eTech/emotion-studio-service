import { App, CreateApp, Slug, UpdateApp } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { createApp, listApps, requireApp, toApp, updateApp } from "../../services/apps.ts";

const params = z.object({ app: Slug });

export const appRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/apps",
      responses: { 200: jsonResponse(z.array(App), "Danh sách app"), ...errorResponses },
    }),
    async (c) => c.json(await listApps(c.var.db), 200),
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps",
      request: { body: jsonBody(CreateApp) },
      responses: { 201: jsonResponse(App, "Đã tạo"), ...errorResponses },
    }),
    async (c) => c.json(await createApp(c.var.db, c.req.valid("json")), 201),
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}",
      request: { params },
      responses: { 200: jsonResponse(App, "App"), ...errorResponses },
    }),
    async (c) => c.json(toApp(await requireApp(c.var.db, c.req.valid("param").app)), 200),
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}",
      request: { params, body: jsonBody(UpdateApp) },
      responses: { 200: jsonResponse(App, "Đã lưu"), ...errorResponses },
    }),
    async (c) => c.json(await updateApp(c.var.db, c.req.valid("param").app, c.req.valid("json")), 200),
  );
