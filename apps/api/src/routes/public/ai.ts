import { AiJob, CreateAiJob, CreditBalance, CreditEntry, Id, Slug } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireUser } from "../../auth/user.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { createJob, getJob, serveResult } from "../../services/ai-jobs.ts";
import { requireApp } from "../../services/apps.ts";
import { getBalance, listEntries } from "../../services/credits.ts";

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
    return c.json(await getBalance(c.var.db, app.id, user.id), 200, noStore);
  },
);

aiRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/credits/entries",
    tags: ["Credit"],
    summary: "200 thay đổi credit gần nhất",
    security,
    request: { params },
    responses: { 200: jsonResponse(z.array(CreditEntry), "Lịch sử"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    return c.json(await listEntries(c.var.db, app.id, user.id), 200, noStore);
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
    request: { params: jobParams },
    responses: {
      200: {
        description: "File âm thanh",
        content: { "application/octet-stream": { schema: z.string().meta({ format: "binary" }) } },
      },
      ...errorResponses,
    },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const { user, app } = await caller(c, slug);
    return serveResult(c.env, c.var.db, app, user.id, id);
  },
);
