import { CompleteUpload, CreateUpload, Id, Slug, StoredFile, Upload, UploadedPart } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { AppError } from "../../lib/errors.ts";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { completeUpload, startUpload, uploadPart } from "../../services/files.ts";

const params = z.object({ app: Slug });
const fileParams = params.extend({ id: Id });
const partNumber = z.coerce.number().int().min(1).max(10_000);

/** Tải file ba bước: khai báo, gửi từng phần, chốt lại. */
export const fileRoutes = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/files",
      request: { params, body: jsonBody(CreateUpload) },
      responses: { 201: jsonResponse(Upload, "Phiên tải lên"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      const input = { ...c.req.valid("json"), appId: app.id, appSlug: app.slug, uploadedBy: c.var.admin.email };
      return c.json(await startUpload(c.env, c.var.db, input), 201);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/files/{id}/parts/{part}",
      request: { params: fileParams.extend({ part: partNumber }) },
      responses: { 200: jsonResponse(UploadedPart, "Đã nhận phần"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id, part } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      const body = c.req.raw.body;
      if (!body) throw new AppError("bad_request", "Thiếu nội dung file");
      const size = Number(c.req.header("Content-Length"));
      return c.json(await uploadPart(c.env, c.var.db, { appId: app.id, fileId: id, partNumber: part, size, body }), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/files/{id}/complete",
      request: { params: fileParams, body: jsonBody(CompleteUpload) },
      responses: { 200: jsonResponse(StoredFile, "File đã sẵn sàng"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      const input = { appId: app.id, fileId: id, parts: c.req.valid("json").parts };
      return c.json(await completeUpload(c.env, c.var.db, input), 200);
    },
  );
