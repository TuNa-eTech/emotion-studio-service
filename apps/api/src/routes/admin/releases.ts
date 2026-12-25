import { CreateRelease, Id, Platform, Release, SetReleaseAsset, Slug, UpdateRelease } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import {
  createRelease,
  deleteRelease,
  getRelease,
  listReleases,
  setReleaseAsset,
  updateRelease,
} from "../../services/releases.ts";

const params = z.object({ app: Slug });
const releaseParams = params.extend({ id: Id });

export const releaseRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/releases",
      request: { params },
      responses: { 200: jsonResponse(z.array(Release), "Danh sách bản phát hành"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await listReleases(c.var.db, app.id, c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/releases",
      request: { params, body: jsonBody(CreateRelease) },
      responses: { 201: jsonResponse(Release, "Đã tạo bản nháp"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await createRelease(c.var.db, app.id, c.req.valid("json"), c.env.API_ORIGIN), 201);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/releases/{id}",
      request: { params: releaseParams },
      responses: { 200: jsonResponse(Release, "Bản phát hành"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await getRelease(c.var.db, app.id, id, c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}/releases/{id}",
      request: { params: releaseParams, body: jsonBody(UpdateRelease) },
      responses: { 200: jsonResponse(Release, "Đã lưu"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await updateRelease(c.var.db, app.id, id, c.req.valid("json"), c.env.API_ORIGIN), 200);
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/apps/{app}/releases/{id}",
      request: { params: releaseParams },
      responses: { 204: { description: "Đã xóa" }, ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      await deleteRelease(c.var.db, app.id, id);
      return c.body(null, 204);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/releases/{id}/assets/{platform}",
      request: { params: releaseParams.extend({ platform: Platform }), body: jsonBody(SetReleaseAsset) },
      responses: { 200: jsonResponse(Release, "Đã gắn file"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id, platform } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      const { fileId } = c.req.valid("json");
      return c.json(await setReleaseAsset(c.var.db, app.id, id, platform, fileId, c.env.API_ORIGIN), 200);
    },
  );
