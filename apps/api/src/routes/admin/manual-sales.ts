import {
  ManualSalesApply,
  ManualSalesImport,
  ManualSalesList,
  ManualSalesPreview,
  ManualSalesQuery,
  ReportResult,
  Slug,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireStudioRole } from "../../auth/studio.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { listManualSales, previewManualSales, applyManualSales } from "../../services/reports/manual-sales.ts";

const params = z.object({ app: Slug });
const root = "/apps/{app}/reports/manual-sales";
async function authorize(c: Context<AppEnv>, slug: string, review: boolean) {
  const { id } = await requireApp(c.var.db, slug);
  requireStudioRole(c.env, c.var.admin.email, id, "view");
  if (review) requireStudioRole(c.env, c.var.admin.email, id, "review");
  return id;
}

export const manualSalesRoutes = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/list`,
      request: { params, body: jsonBody(ManualSalesQuery) },
      responses: { 200: jsonResponse(ManualSalesList, "Phí và tỷ giá từng đơn ngoài hệ thống thanh toán"), ...errorResponses },
    }),
    async (c) => {
      const app = await authorize(c, c.req.valid("param").app, false);
      return c.json(await listManualSales(c.env.DB, app, c.req.valid("json")), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/preview`,
      request: { params, body: jsonBody(ManualSalesImport) },
      responses: { 200: jsonResponse(ManualSalesPreview, "Xem trước đối soát đơn ngoài hệ thống thanh toán"), ...errorResponses },
    }),
    async (c) => {
      const app = await authorize(c, c.req.valid("param").app, true);
      return c.json(await previewManualSales(c.env.DB, app, c.req.valid("json")), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/apply`,
      request: { params, body: jsonBody(ManualSalesApply) },
      responses: { 200: jsonResponse(ReportResult, "Ghi nhận đối soát đơn ngoài hệ thống thanh toán"), ...errorResponses },
    }),
    async (c) => {
      const app = await authorize(c, c.req.valid("param").app, true);
      return c.json(await applyManualSales(c.env.DB, app, c.var.admin.email, c.req.valid("json")), 200);
    },
  );
