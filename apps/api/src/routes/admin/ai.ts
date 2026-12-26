import { requireStudioRole } from "../../auth/studio.ts";
import { recheckMedia } from "../../services/media-worker.ts";
import {
  RecheckAiJob,
  AdminAiJob,
  AiJobStatus,
  CreditBalance,
  GrantCredits,
  Id,
  ResolveAiJob,
  Slug,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { adminJob, listJobs, resolveJob } from "../../services/ai-jobs.ts";
import { requireApp } from "../../services/apps.ts";
import { grantCredits } from "../../services/credits.ts";

const params = z.object({ app: Slug });

export const aiRoutes = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/credits/grants",
      request: { params, body: jsonBody(GrantCredits) },
      responses: { 200: jsonResponse(CreditBalance, "Số dư sau khi cộng"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      requireStudioRole(c.env, c.var.admin.email, app.id, "review");
      const input = { ...c.req.valid("json"), appId: app.id, grantedBy: c.var.admin.email };
      return c.json(await grantCredits(c.var.db, input), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/ai/jobs",
      request: { params, query: z.object({ status: AiJobStatus.optional() }) },
      responses: { 200: jsonResponse(z.array(AdminAiJob), "200 job mới nhất"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      requireStudioRole(c.env, c.var.admin.email, app.id, "view");
      return c.json(await listJobs(c.env, c.var.db, app, c.req.valid("query").status), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/ai/jobs/{id}/recheck",
      request: { params: params.extend({ id: Id }), body: jsonBody(RecheckAiJob) },
      responses: { 200: jsonResponse(AdminAiJob, "Đã yêu cầu kiểm tra video"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      const actor = c.var.admin.email;
      requireStudioRole(c.env, actor, app.id, "review");
      requireStudioRole(c.env, actor, app.id, "view");
      await recheckMedia(c.env, c.var.db, app.id, id, actor, c.req.valid("json").reason);
      return c.json(await adminJob(c.env, c.var.db, app, id), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/ai/jobs/{id}/resolve",
      request: { params: params.extend({ id: Id }), body: jsonBody(ResolveAiJob) },
      responses: { 200: jsonResponse(AdminAiJob, "Đã kết luận"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      requireStudioRole(c.env, c.var.admin.email, app.id, "review");
      const input = { ...c.req.valid("json"), app, jobId: id, resolvedBy: c.var.admin.email };
      return c.json(await resolveJob(c.env, c.var.db, input), 200);
    },
  );
