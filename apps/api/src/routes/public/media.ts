import { AiAsset, AiUpload, AiUploadPart, Id, Slug, StartAiUpload } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireUser } from "../../auth/user.ts";
import { AppError } from "../../lib/errors.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { cancelAsset, completeAsset, putAssetPart, startAsset } from "../../services/media-assets.ts";
import { mediaRuntime } from "../../services/media-runtime.ts";

const path = "/me/apps/{app}/ai/uploads";
const params = z.object({ app: Slug });
const upload = params.extend({ id: Id });
const common = { tags: ["AI"], security: [{ bearer: [] }] };
const noStore = { "Cache-Control": "private, no-store" };

async function owner(c: Context<AppEnv>, slug: string) {
  const user = await requireUser(c.env, c.req.raw.headers);
  return { appId: (await requireApp(c.var.db, slug)).id, userId: user.id };
}

export const mediaRoutes = createRouter()
  .openapi(
    createRoute({
      ...common,
      method: "post",
      path,
      request: { params, body: jsonBody(StartAiUpload) },
      responses: { 200: jsonResponse(AiUpload, "Phiên tải riêng"), ...errorResponses },
    }),
    async (c) => {
      const who = await owner(c, c.req.valid("param").app);
      const result = await startAsset(
        c.env,
        c.var.db,
        { ...who, ...c.req.valid("json") },
        mediaRuntime.requireAiAccess,
      );
      return c.json(result, 200, noStore);
    },
  )
  .openapi(
    createRoute({
      ...common,
      method: "put",
      path: `${path}/{id}/parts/{part}`,
      request: {
        params: upload.extend({ part: z.coerce.number().int().positive() }),
        body: { content: { "application/octet-stream": { schema: z.string().meta({ format: "binary" }) } } },
      },
      responses: { 200: jsonResponse(AiUploadPart, "Đã nhận phần"), ...errorResponses },
    }),
    async (c) => {
      const { app, id, part } = c.req.valid("param");
      const who = await owner(c, app);
      const body = c.req.raw.body;
      if (!body) throw new AppError("bad_request", "Thiếu dữ liệu");
      const size = Number(c.req.header("Content-Length"));
      return c.json(await putAssetPart(c.env, c.var.db, { ...who, id, part, size, body }), 200, noStore);
    },
  )
  .openapi(
    createRoute({
      ...common,
      method: "post",
      path: `${path}/{id}/complete`,
      request: { params: upload },
      responses: { 200: jsonResponse(AiAsset, "Tư liệu đã kiểm tra"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      return c.json(await completeAsset(c.env, c.var.db, { ...(await owner(c, app)), id }), 200, noStore);
    },
  )
  .openapi(
    createRoute({
      ...common,
      method: "delete",
      path: `${path}/{id}`,
      request: { params: upload },
      responses: { 204: { description: "Đã hủy phiên" }, ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      await cancelAsset(c.env, c.var.db, { ...(await owner(c, app)), id });
      return c.body(null, 204, noStore);
    },
  );
