import { bodyLimit } from "hono/body-limit";
import {
  AGENT_MAX_BODY_BYTES,
  AgentCall,
  AgentCallStatus,
  AgentModels,
  AgentTurn,
  OpenTurn,
  FinishTurn,
  Slug,
  Id,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireUser } from "../../auth/user.ts";
import { type AppEnv, createRouter, jsonResponse, jsonBody, errorResponses } from "../../lib/http.ts";
import { AppError } from "../../lib/errors.ts";
import { requireApp } from "../../services/apps.ts";
import { readWallet } from "../../services/studio-access.ts";
import { models } from "../../services/agent/config.ts";
import { openTurn, admitCall, callStatus, finishTurn } from "../../services/agent/turns.ts";
import { streamCall } from "../../services/agent/run.ts";

export const agentRoutes = createRouter();
const base = "/me/apps/{app}/agent";
const params = z.object({ app: Slug });
const turn = params.extend({ id: Id });
const call = turn.extend({ key: Id });
const common = { tags: ["Emotion"], security: [{ bearer: [] }] };
const path = base + "/turns/{id}/calls/{key}";
async function owner(c: Context<AppEnv>, slug: string) {
  const user = await requireUser(c.env, c.req.raw.headers);
  return { appId: (await requireApp(c.var.db, slug)).id, userId: user.id };
}
agentRoutes.use("/me/apps/:app/agent/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
agentRoutes.use(
  "/me/apps/:app/agent/*",
  bodyLimit({
    maxSize: AGENT_MAX_BODY_BYTES,
    onError: () => {
      throw new AppError("bad_request", "Nội dung vượt quá 8 MiB");
    },
  }),
);
agentRoutes.openapi(
  createRoute({
    ...common,
    method: "get",
    path: base + "/models",
    request: { params },
    responses: { 200: jsonResponse(AgentModels, "Danh sách model"), ...errorResponses },
  }),
  async (c) => {
    const o = await owner(c, c.req.valid("param").app);
    return c.json(AgentModels.parse(await models(c.env, c.var.db, await readWallet(c.var.db, o.appId, o.userId))), 200);
  },
);
agentRoutes.openapi(
  createRoute({
    ...common,
    method: "post",
    path: base + "/turns",
    request: { params, body: jsonBody(OpenTurn) },
    responses: { 200: jsonResponse(AgentTurn, "Mở lượt"), ...errorResponses },
  }),
  async (c) =>
    c.json(await openTurn(c.env, c.var.db, await owner(c, c.req.valid("param").app), c.req.valid("json")), 200),
);
agentRoutes.openapi(
  createRoute({
    ...common,
    method: "post",
    path: base + "/turns/{id}/finish",
    request: { params: turn, body: jsonBody(FinishTurn) },
    responses: { 200: jsonResponse(AgentTurn, "Kết thúc lượt"), ...errorResponses },
  }),
  async (c) => {
    const { id, app } = c.req.valid("param");
    return c.json(await finishTurn(c.var.db, await owner(c, app), id, c.req.valid("json")), 200);
  },
);
agentRoutes.openapi(
  createRoute({
    ...common,
    method: "get",
    path,
    request: { params: call },
    responses: { 200: jsonResponse(AgentCallStatus, "Trạng thái lần gọi"), ...errorResponses },
  }),
  async (c) => {
    const { id, key, app } = c.req.valid("param");
    return c.json(await callStatus(c.var.db, await owner(c, app), id, key), 200);
  },
);
agentRoutes.openapi(
  createRoute({
    ...common,
    method: "post",
    path,
    request: { params: call, body: jsonBody(AgentCall) },
    responses: {
      200: { description: "Câu trả lời", content: { "text/event-stream": { schema: z.string() } } },
      ...errorResponses,
    },
  }),
  async (c) => {
    const { id, key, app } = c.req.valid("param");
    const body = c.req.valid("json");
    const admitted = await admitCall(c.env, c.var.db, await owner(c, app), id, key, body);
    return c.body(streamCall(c.var.db, admitted, body, c.req.raw.signal, c.executionCtx), 200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
  },
);
