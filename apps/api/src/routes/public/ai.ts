import {
  AiAccess,
  AiCatalog,
  AiQuote,
  QuoteInput,
  CreditPage,
  AiJob,
  CreateAiJob,
  CreditBalance,
  CreditEntry,
  Id,
  Slug,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireUser } from "../../auth/user.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { createJob, getJob, jobByKey, serveResult } from "../../services/ai-jobs.ts";
import { requireApp } from "../../services/apps.ts";
import { quote } from "../../services/admission.ts";
import { publicBalance, publicAccess } from "../../services/studio-access.ts";
import { catalogFor } from "../../services/studio-config.ts";
import { listEntries } from "../../services/credits.ts";

/** Credit và job AI của người đang đăng nhập. App desktop gọi vào đây thay vì gọi thẳng nhà cung cấp. */
export const aiRoutes = createRouter();

const security = [{ bearer: [] }];
const params = z.object({ app: Slug });
const jobParams = params.extend({ id: Id });
const noStore = { "Cache-Control": "no-store" };

async function caller(c: Context<AppEnv>, slug: string) {
  const user = await requireUser(c.env, c.req.raw.headers);
  return { user, app: await requireApp(c.var.db, slug) };
}

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/credits",
    tags: ["Credit"],
    summary: "Số dư credit",
    security,
    request: { params },
    responses: { 200: jsonResponse(CreditBalance, "Số dư"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    return c.json(await publicBalance(c.env, c.var.db, app.id, user.id), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/credits/entries",
    tags: ["Credit"],
    summary: "Lịch sử credit, tối đa 200 dòng mỗi trang",
    security,
    request: { params, query: CreditPage },
    responses: { 200: jsonResponse(z.array(CreditEntry), "Lịch sử"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    return c.json(await listEntries(c.var.db, app.id, user.id, c.req.valid("query")), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "post",
    path: "/me/apps/{app}/ai/jobs",
    tags: ["AI"],
    summary: "Tạo job AI và giữ credit",
    description: "Khi không nhận được phản hồi, gửi lại với cùng `requestKey`: API trả về job đã có và không trừ thêm.",
    security,
    request: { params, body: jsonBody(CreateAiJob) },
    responses: { 202: jsonResponse(AiJob, "Đã nhận"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    const job = await createJob(c.env, c.var.db, { ...c.req.valid("json"), app, userId: user.id });
    return c.json(job, 202, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/ai/jobs/{id}",
    tags: ["AI"],
    summary: "Trạng thái job",
    security,
    request: { params: jobParams },
    responses: { 200: jsonResponse(AiJob, "Job"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const { user, app } = await caller(c, slug);
    return c.json(await getJob(c.env, c.var.db, app, user.id, id), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/ai/jobs/{id}/result",
    tags: ["AI"],
    summary: "Tải file kết quả",
    security,
    request: { params: jobParams, query: z.object({ index: z.coerce.number().int().min(0).max(99).optional() }) },
    responses: {
      200: {
        description: "Tệp kết quả riêng tư",
        content: { "application/octet-stream": { schema: z.string().meta({ format: "binary" }) } },
      },
      ...errorResponses,
    },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const { user, app } = await caller(c, slug);
    return serveResult(c.env, c.var.db, app, user.id, id, c.req.valid("query").index);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/ai/access",
    tags: ["AI"],
    security,
    request: { params },
    responses: { 200: jsonResponse(AiAccess, "Quyền và hạn mức"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    const access = await publicAccess(c.env, c.var.db, app.id, user.id);
    return c.json(access, 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/ai/catalog",
    tags: ["AI"],
    security,
    request: { params },
    responses: { 200: jsonResponse(AiCatalog, "Chức năng đã mở"), ...errorResponses },
  }),
  async (c) => {
    const { app, user } = await caller(c, c.req.valid("param").app);
    return c.json(await catalogFor(c.env, c.var.db, app.id, user.id), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "post",
    path: "/me/apps/{app}/ai/quotes",
    tags: ["AI"],
    security,
    request: { params, body: jsonBody(QuoteInput) },
    responses: { 200: jsonResponse(AiQuote, "Báo giá"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    return c.json(await quote(c.env, c.var.db, { appId: app.id, userId: user.id }, c.req.valid("json")), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/ai/jobs",
    tags: ["AI"],
    security,
    request: { params, query: z.object({ requestKey: Id }) },
    responses: { 200: jsonResponse(AiJob, "Tra cứu theo mã yêu cầu"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    return c.json(await jobByKey(c.env, c.var.db, app, user.id, c.req.valid("query").requestKey), 200, noStore);
  },
);
