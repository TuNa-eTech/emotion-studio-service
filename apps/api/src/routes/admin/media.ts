import { MediaSafety, Slug, UpdateMediaSafety } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { readSafety, updateSafety } from "../../services/media-budget.ts";
import { mediaRuntime } from "../../services/media-runtime.ts";

const path = "/apps/{app}/ai/safety";
const params = z.object({ app: Slug });
const responses = { 200: jsonResponse(MediaSafety, "Kiểm soát chi phí"), ...errorResponses };

export const mediaRoutes = createRouter()
  .openapi(createRoute({ path, method: "get", request: { params }, responses }), async (c) => {
    const { id } = await requireApp(c.var.db, c.req.valid("param").app);
    mediaRuntime.requireStudioRole(c.env, c.var.admin.email, id, "view");
    return c.json(await readSafety(c.var.db, id), 200);
  })
  .openapi(
    createRoute({
      path,
      method: "put",
      request: { params, body: jsonBody(UpdateMediaSafety) },
      responses,
    }),
    async (c) => {
      const { id } = await requireApp(c.var.db, c.req.valid("param").app);
      const actor = c.var.admin.email;
      mediaRuntime.requireStudioRole(c.env, actor, id, "publish");
      return c.json(await updateSafety(c.var.db, id, actor, c.req.valid("json")), 200);
    },
  );
