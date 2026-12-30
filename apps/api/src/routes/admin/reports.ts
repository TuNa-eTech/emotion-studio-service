import { insights } from "../../services/reports/insights.ts";
import {
  ReportFilter,
  InsightFilter,
  InsightOverview,
  InsightUsers,
  InsightDetail,
  ReportRule,
  FinancialReport,
  ReportCsv,
  ReportResult,
  CostApply,
  CostImport,
  CostPreview,
  Slug,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireStudioRole } from "../../auth/studio.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { csv } from "../../services/reports/finance.ts";
import { readReport } from "../../services/reports/read.ts";
import { preview, applyCosts, saveRule } from "../../services/reports/reconcile.ts";

export const reportRoutes = createRouter();
async function authorize(c: Context<AppEnv>, slug: string, role: "view" | "edit" | "review") {
  const { id } = await requireApp(c.var.db, slug);
  requireStudioRole(c.env, c.var.admin.email, id, "view");
  if (role !== "view") requireStudioRole(c.env, c.var.admin.email, id, role);
  return id;
}
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/query",
    request: { params: z.object({ app: Slug }), body: jsonBody(ReportFilter) },
    responses: {
      200: jsonResponse(FinancialReport, "Báo cáo AI"),
      ...errorResponses,
    },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "view");
    const input = c.req.valid("json");
    return c.json(await readReport(c.env, id, input), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/export",
    request: { params: z.object({ app: Slug }), body: jsonBody(ReportFilter) },
    responses: {
      200: jsonResponse(ReportCsv, "Báo cáo AI"),
      ...errorResponses,
    },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "review");
    const input = c.req.valid("json");
    return c.json({ csv: csv(await readReport(c.env, id, input, true)) }, 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/preview",
    request: { params: z.object({ app: Slug }), body: jsonBody(CostImport) },
    responses: {
      200: jsonResponse(CostPreview, "Báo cáo AI"),
      ...errorResponses,
    },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "review");
    const input = c.req.valid("json");
    return c.json(await preview(c.env.DB, id, input), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/apply",
    request: { params: z.object({ app: Slug }), body: jsonBody(CostApply) },
    responses: {
      200: jsonResponse(ReportResult, "Báo cáo AI"),
      ...errorResponses,
    },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "review");
    const input = c.req.valid("json");
    return c.json(await applyCosts(c.env.DB, id, c.var.admin.email, input), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/rules",
    request: { params: z.object({ app: Slug }), body: jsonBody(ReportRule) },
    responses: {
      200: jsonResponse(ReportResult, "Báo cáo AI"),
      ...errorResponses,
    },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "edit");
    const input = c.req.valid("json");
    return c.json(await saveRule(c.env.DB, id, c.var.admin.email, input), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/overview",
    request: { params: z.object({ app: Slug }), body: jsonBody(InsightFilter) },
    responses: { 200: jsonResponse(InsightOverview, "Tổng quan kinh doanh"), ...errorResponses },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await insights(c.env, id, c.req.valid("json"), "overview"), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/users",
    request: { params: z.object({ app: Slug }), body: jsonBody(InsightFilter) },
    responses: { 200: jsonResponse(InsightUsers, "Chi phí theo người dùng"), ...errorResponses },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await insights(c.env, id, c.req.valid("json"), "users"), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/users/detail",
    request: {
      params: z.object({ app: Slug }),
      body: jsonBody(InsightFilter.safeExtend({ userId: z.string().trim().min(1).max(320) })),
    },
    responses: { 200: jsonResponse(InsightDetail, "Chi tiết sử dụng"), ...errorResponses },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await insights(c.env, id, c.req.valid("json"), "detail"), 200);
  },
);
reportRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/reports/users/export",
    request: { params: z.object({ app: Slug }), body: jsonBody(InsightFilter) },
    responses: { 200: jsonResponse(ReportCsv, "Xuất toàn kỳ theo người dùng"), ...errorResponses },
  }),
  async (c) => {
    const id = await authorize(c, c.req.valid("param").app, "review");
    return c.json(await insights(c.env, id, c.req.valid("json"), "export"), 200);
  },
);
