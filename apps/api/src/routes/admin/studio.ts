import { startProbe } from "../../services/agent/probe.ts";
import { estimateMessage, listTurns, adjustTurn } from "../../services/agent/admin.ts";
import { requireUserByEmail } from "../../services/licenses.ts";
import { adminLedger } from "../../services/credits.ts";
import {
  AgentProbe,
  AgentPreview,
  AgentEstimate,
  TurnFilter,
  TurnPage,
  TurnAdjustment,
  TurnReceipt,
  AdminLedgerPage,
  AudienceLookup,
  AudienceUser,
  CreditPage,
  AdjustAiJob,
  AdminAiJob,
  AiAccess,
  ApproveModel,
  ChangeConnection,
  CheckTrial,
  Connection,
  ConnectionCheck,
  ModelApproval,
  Id,
  NewConnection,
  PreviewPrice,
  PricePreview,
  PublishStudio,
  RunTrial,
  SaveStudioDraft,
  Slug,
  StudioAuditEntry,
  StudioPermissions,
  StudioScope,
  StudioState,
  StudioVersion,
  TrialResult,
  WalletAuditRequest,
  WalletMigrateRequest,
  WalletReport,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { preview } from "../../ai/pricing.ts";
import { requireStudioRole } from "../../auth/studio.ts";
import { AppError } from "../../lib/errors.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { adminJob } from "../../services/ai-jobs.ts";
import { requireApp } from "../../services/apps.ts";
import {
  auditHistory,
  checkConnection,
  changeConnection,
  listConnections,
  newConnection,
  testConnection,
} from "../../services/connections.ts";
import { adjustJob } from "../../services/settlement.ts";
import { approveModel, listApprovals } from "../../services/model-approvals.ts";
import { checkTrial, runTrial, trialFile } from "../../services/model-trials.ts";
import { publishStudio } from "../../services/studio-config.ts";
import { appendVersion, history, state } from "../../services/studio-versions.ts";
import { inspectAccess, inspectWallets } from "../../services/wallet-audit.ts";

const params = z.object({ app: Slug });
const byId = params.extend({ id: Id });
const scoped = params.extend({ scope: StudioScope });
const root = "/apps/{app}/ai";
const settings = `${root}/settings/{scope}` as const;
const connections = `${root}/connections` as const;
type Role = Parameters<typeof requireStudioRole>[3];

async function authorize(c: Context<AppEnv>, slug: string, role: Role) {
  const app = await requireApp(c.var.db, slug);
  requireStudioRole(c.env, c.var.admin.email, app.id, role);
  return app;
}
export const studioRoutes = createRouter();

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/audience/lookup`,
    request: { params, body: jsonBody(AudienceLookup) },
    responses: { 200: jsonResponse(AudienceUser, "Mã tài khoản đã đăng nhập"), ...errorResponses },
  }),
  async (c) => {
    await authorize(c, c.req.valid("param").app, "view");
    const owner = await requireUserByEmail(c.var.db, c.req.valid("json").email);
    return c.json({ userId: owner.id }, 200, { "Cache-Control": "no-store" });
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/permissions`,
    request: { params },
    responses: { 200: jsonResponse(StudioPermissions, "Quyền hiện có"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    const roles = StudioPermissions.element.options.filter((role) => {
      try {
        requireStudioRole(c.env, c.var.admin.email, app.id, role);
        return true;
      } catch {
        return false;
      }
    });
    return c.json(roles, 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: connections,
    request: { params },
    responses: { 200: jsonResponse(z.array(Connection), "Kết nối"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await listConnections(c.env, c.var.db, app.id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: connections,
    request: { params, body: jsonBody(NewConnection) },
    responses: { 201: jsonResponse(Connection, "Đã thêm kết nối"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "secrets");
    return c.json(await newConnection(c.env, c.var.db, app.id, c.var.admin.email, c.req.valid("json")), 201);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "patch",
    path: `${connections}/{id}`,
    request: { params: byId, body: jsonBody(ChangeConnection) },
    responses: { 200: jsonResponse(Connection, "Đã lưu"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const app = await authorize(c, slug, "secrets");
    return c.json(await changeConnection(c.env, c.var.db, app.id, id, c.var.admin.email, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${connections}/{id}/test`,
    request: { params: byId },
    responses: { 200: jsonResponse(Connection, "Trạng thái xác minh"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const app = await authorize(c, slug, "secrets");
    return c.json(await testConnection(c.env, c.var.db, app.id, id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${connections}/{id}/models`,
    request: { params: byId },
    responses: { 200: jsonResponse(ConnectionCheck, "Kết quả hỏi danh sách model"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const app = await authorize(c, slug, "secrets");
    return c.json(await checkConnection(c.env, c.var.db, app.id, id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/approvals`,
    request: { params },
    responses: { 200: jsonResponse(z.array(ModelApproval), "Model đã duyệt"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await listApprovals(c.env, c.var.db, app.id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/approvals`,
    request: { params, body: jsonBody(ApproveModel) },
    responses: { 200: jsonResponse(z.array(ModelApproval), "Model đã duyệt"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "publish");
    return c.json(await approveModel(c.env, c.var.db, app.id, c.var.admin.email, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/trials`,
    request: { params, body: jsonBody(RunTrial) },
    responses: { 200: jsonResponse(TrialResult, "Kết quả gọi thật một lần"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "publish");
    return c.json(await runTrial(c.env, c.var.db, app.id, c.var.admin.email, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/trials/{id}/check`,
    request: { params: byId, body: jsonBody(CheckTrial) },
    responses: { 200: jsonResponse(TrialResult, "Trạng thái video chạy thử"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const app = await authorize(c, slug, "publish");
    return c.json(await checkTrial(c.env, c.var.db, app.id, id, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/trials/{id}/files/{index}`,
    request: { params: byId.extend({ index: z.coerce.number().int().min(0).max(1) }) },
    responses: { 200: { description: "Tệp chạy thử" }, ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id, index } = c.req.valid("param");
    const app = await authorize(c, slug, "publish");
    return trialFile(c.env, app.id, id, index);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/audit`,
    request: { params },
    responses: { 200: jsonResponse(z.array(StudioAuditEntry), "Lịch sử quản trị"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await auditHistory(c.var.db, app.id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: settings,
    request: { params: scoped },
    responses: { 200: jsonResponse(StudioState, "Cấu hình nháp và bản đang áp dụng"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, scope } = c.req.valid("param");
    const app = await authorize(c, slug, "view");
    return c.json(await state(c.var.db, app.id, scope), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${settings}/history`,
    request: { params: scoped },
    responses: { 200: jsonResponse(z.array(StudioVersion), "Lịch sử cấu hình"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, scope } = c.req.valid("param");
    const app = await authorize(c, slug, "view");
    return c.json(await history(c.var.db, app.id, scope), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "put",
    path: settings,
    request: { params: scoped, body: jsonBody(SaveStudioDraft) },
    responses: { 200: jsonResponse(StudioState, "Đã lưu nháp"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, scope } = c.req.valid("param");
    const app = await authorize(c, slug, "edit");
    const input = c.req.valid("json");
    if (scope !== input.settings.scope) throw new AppError("invalid_state", "Sai phạm vi cấu hình");
    return c.json(
      await appendVersion(c.var.db, { ...input, appId: app.id, actor: c.var.admin.email, published: false }),
      200,
    );
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${settings}/publish`,
    request: { params: scoped, body: jsonBody(PublishStudio) },
    responses: { 200: jsonResponse(StudioState, "Đã công bố"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, scope } = c.req.valid("param");
    const app = await authorize(c, slug, "publish");
    return c.json(await publishStudio(c.env, c.var.db, app.id, scope, c.var.admin.email, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/preview-price`,
    request: { params, body: jsonBody(PreviewPrice) },
    responses: { 200: jsonResponse(PricePreview, "Giá mẫu và mức rủi ro"), ...errorResponses },
  }),
  async (c) => {
    await authorize(c, c.req.valid("param").app, "view");
    const { catalog, index, units } = c.req.valid("json");
    return c.json(preview(catalog, catalog.models[index], units), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/jobs/{id}/adjustments`,
    request: { params: byId, body: jsonBody(z.union([AdjustAiJob, TurnAdjustment])) },
    responses: { 200: jsonResponse(z.union([AdminAiJob, TurnReceipt]), "Đã điều chỉnh"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const app = await authorize(c, slug, "review");
    const input = c.req.valid("json");
    if ("target" in input) return c.json(await adjustTurn(c.var.db, app.id, id, c.var.admin.email, input), 200);
    // Kiểm tra đúng loại job trước khi hoàn. Sau khi ghi sổ mới kiểm tra thì đã muộn.
    await adminJob(c.env, c.var.db, app, id);
    await adjustJob(c.var.db, app.id, id, c.var.admin.email, c.req.valid("json"));
    return c.json(await adminJob(c.env, c.var.db, app, id), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/wallets/audit`,
    request: { params, body: jsonBody(WalletAuditRequest) },
    responses: { 200: jsonResponse(WalletReport, "Đối chiếu ví, chỉ đọc"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    return c.json(await inspectWallets(c.var.db, app.id, c.req.valid("json")), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: `${root}/wallets/migrate`,
    request: { params, body: jsonBody(WalletMigrateRequest) },
    responses: { 200: jsonResponse(WalletReport, "Liên kết lịch sử đã xác minh"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "review");
    const input = c.req.valid("json");
    return c.json(
      await inspectWallets(c.var.db, app.id, input, { actor: c.var.admin.email, reason: input.reason }),
      200,
    );
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/users/{userId}/access`,
    request: { params: params.extend({ userId: z.string().min(1).max(200) }) },
    responses: { 200: jsonResponse(AiAccess, "Quyền và ví theo tài khoản"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, userId } = c.req.valid("param");
    const app = await authorize(c, slug, "view");
    return c.json(await inspectAccess(c.var.db, app.id, userId), 200);
  },
);

studioRoutes.openapi(
  createRoute({
    method: "get",
    path: `${root}/users/{userId}/entries`,
    request: { params: params.extend({ userId: z.string().min(1).max(200) }), query: CreditPage },
    responses: { 200: jsonResponse(AdminLedgerPage, "Sổ credit theo tài khoản và ứng dụng"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, userId } = c.req.valid("param");
    const app = await authorize(c, slug, "view");
    return c.json(await adminLedger(c.var.db, app.id, userId, c.req.valid("query")), 200, {
      "Cache-Control": "private, no-store",
    });
  },
);

studioRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/studio/agent/tests",
    request: { params, body: jsonBody(AgentProbe) },
    responses: {
      200: { content: { "text/event-stream": { schema: z.string() } }, description: "Kết quả từng bước" },
      ...errorResponses,
    },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "publish");
    return c.body(
      await startProbe(
        c.env,
        c.var.db,
        app.id,
        c.var.admin.email,
        c.req.valid("json"),
        c.req.raw.signal,
        c.executionCtx,
      ),
      200,
      { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
    );
  },
);
studioRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/studio/agent/turns",
    request: { params, query: TurnFilter },
    responses: { 200: jsonResponse(TurnPage, "Tin nhắn Emotion"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    return c.json(TurnPage.parse(await listTurns(c.var.db, app.id, c.req.valid("query"))), 200);
  },
);
studioRoutes.openapi(
  createRoute({
    method: "post",
    path: "/apps/{app}/studio/agent/estimate",
    request: { params, body: jsonBody(AgentPreview) },
    responses: { 200: jsonResponse(AgentEstimate, "Ví dụ tính phí"), ...errorResponses },
  }),
  async (c) => {
    const app = await authorize(c, c.req.valid("param").app, "view");
    const { price, formula } = c.req.valid("json");
    return c.json(await estimateMessage(c.var.db, app.id, price, formula), 200);
  },
);
