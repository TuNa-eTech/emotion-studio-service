import {
  GrantHistory,
  GrantHistoryQuery,
  GrantLookup,
  GrantReceipt,
  GrantTarget,
  ManualGrant,
  Slug,
  Id,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { hasStudioRole, requireStudioRole } from "../../auth/studio.ts";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { cancelGrant, grantHistory, grantTarget, issueGrant } from "../../services/manual-grants.ts";

const params = z.object({ app: Slug });
const root = "/apps/{app}/manual-grants";

export const manualGrantRoutes = createRouter()
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/lookup`,
      request: { params, body: jsonBody(GrantLookup) },
      responses: { 200: jsonResponse(GrantTarget, "Quyền của tài khoản trong app"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      const view = hasStudioRole(c.env, c.var.admin.email, app.id, "view");
      return c.json(await grantTarget(c.env, c.var.db, app.id, c.req.valid("json").email, view), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: root,
      request: { params, body: jsonBody(ManualGrant) },
      responses: { 200: jsonResponse(GrantReceipt, "Biên nhận cấp thủ công"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      const actor = c.var.admin.email;
      const input = c.req.valid("json");
      // License riêng giữ quyền Access như trước. Mọi đơn và lần cộng credit cần quyền đối soát của app.
      if (input.payment?.feeMinor !== undefined) requireStudioRole(c.env, actor, app.id, "view");
      if (input.credits || input.payment) requireStudioRole(c.env, actor, app.id, "review");
      return c.json(await issueGrant(c.var.db, app.id, actor, input), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/{id}/cancel`,
      request: { params: params.extend({ id: Id }), body: jsonBody(z.strictObject({})) },
      responses: { 200: jsonResponse(GrantReceipt, "Đã hủy đơn chờ"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      requireStudioRole(c.env, c.var.admin.email, app.id, "review");
      return c.json(await cancelGrant(c.var.db, app.id, id, c.var.admin.email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: `${root}/history`,
      request: { params, body: jsonBody(GrantHistoryQuery) },
      responses: { 200: jsonResponse(GrantHistory, "Lịch sử cấp thủ công và đơn ngoài Polar"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      requireStudioRole(c.env, c.var.admin.email, app.id, "view");
      return c.json(await grantHistory(c.var.db, app.id, c.req.valid("json")), 200);
    },
  );
