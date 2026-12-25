import { CreateTemplate, Id, SetTemplateVariant, Slug, Template, UpdateTemplate } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  setTemplateVariant,
  updateTemplate,
} from "../../services/templates.ts";

const params = z.object({ app: Slug });
const templateParams = params.extend({ id: Id });

export const templateRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/templates",
      request: { params },
      responses: { 200: jsonResponse(z.array(Template), "Danh sách mẫu"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await listTemplates(c.var.db, app.id, c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/templates",
      request: { params, body: jsonBody(CreateTemplate) },
      responses: { 201: jsonResponse(Template, "Đã tạo bản nháp"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await createTemplate(c.var.db, app.id, c.req.valid("json"), c.env.API_ORIGIN), 201);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/templates/{id}",
      request: { params: templateParams },
      responses: { 200: jsonResponse(Template, "Mẫu"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await getTemplate(c.var.db, app.id, id, c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}/templates/{id}",
      request: { params: templateParams, body: jsonBody(UpdateTemplate) },
      responses: { 200: jsonResponse(Template, "Đã lưu"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await updateTemplate(c.var.db, app.id, id, c.req.valid("json"), c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/apps/{app}/templates/{id}",
      request: { params: templateParams },
      responses: { 204: { description: "Đã xóa" }, ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      await deleteTemplate(c.var.db, app.id, id, c.env.API_ORIGIN);
      return c.body(null, 204);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/templates/{id}/variants/{variant}",
      request: { params: templateParams.extend({ variant: Slug }), body: jsonBody(SetTemplateVariant) },
      responses: { 200: jsonResponse(Template, "Đã gắn biến thể"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id, variant } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      const input = c.req.valid("json");
      return c.json(await setTemplateVariant(c.var.db, app.id, id, variant, input, c.env.API_ORIGIN), 200);
    },
  );
