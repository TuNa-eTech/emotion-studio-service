import {
  BillingEvent,
  BillingIssue,
  BillingOffer,
  BillingOrderDetail,
  BillingOrderPage,
  BillingOrderQuery,
  BillingOverview,
  BillingProduct,
  BillingProvider,
  BillingProviderCard,
  BillingProviderCheck,
  BillingSubscription,
  CreateOffer,
  Id,
  OfferCheck,
  PublishOffer,
  ReconcileResult,
  ResolveIssue,
  SalesQuery,
  SalesReport,
  SetActiveProvider,
  SetDisputeFee,
  SetOfferLink,
  SetProviderKey,
  SetSales,
  Slug,
  UpdateOffer,
  WithReason,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { requireStudioRole } from "../../auth/studio.ts";
import { AppError } from "../../lib/errors.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import * as billing from "../../services/billing/admin.ts";
import * as offers from "../../services/billing/offers.ts";
import * as providers from "../../services/billing/providers-admin.ts";
import { describeError } from "../../services/billing/providers/errors.ts";
import { billingEnvironment, loadGateways } from "../../services/billing/providers/registry.ts";
import { reconcile } from "../../services/billing/reconcile.ts";

type StaffRole = Parameters<typeof requireStudioRole>[3];
const params = z.object({ app: Slug });
const itemParams = params.extend({ id: Id });
const providerParams = params.extend({ provider: BillingProvider });
const linkParams = itemParams.extend({ provider: BillingProvider });

async function staff(c: Context<AppEnv>, slug: string, role: StaffRole) {
  const { email } = c.var.admin;
  const app = await requireApp(c.var.db, slug);
  requireStudioRole(c.env, email, app.id, role);
  return { appId: app.id, email };
}

export const billingRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/overview",
      request: { params },
      responses: { 200: jsonResponse(BillingOverview, "Tình trạng bán hàng"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.getOverview(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/providers",
      request: { params: params },
      responses: { 200: jsonResponse(z.array(BillingProviderCard), "Các cổng thanh toán"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await providers.listProviders(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/billing/active-provider",
      request: { params: params, body: jsonBody(SetActiveProvider) },
      responses: { 200: jsonResponse(z.array(BillingProviderCard), "Sau khi đổi cổng dùng cho lần mua mới"), ...errorResponses },
    }),
    async (c) => {
      const { appId, email } = await staff(c, c.req.valid("param").app, "publish");
      await offers.setActiveProvider(c.env, c.var.db, appId, c.req.valid("json"), email);
      return c.json(await providers.listProviders(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/billing/providers/{provider}/key",
      request: { params: providerParams, body: jsonBody(SetProviderKey) },
      responses: { 200: jsonResponse(BillingProviderCard, "Đã kiểm tra và lưu khóa dạng mã hóa"), ...errorResponses },
    }),
    async (c) => {
      const { app, provider } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "secrets");
      return c.json(await providers.setProviderKey(c.env, c.var.db, appId, provider, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/providers/{provider}/webhook",
      request: { params: providerParams, body: jsonBody(WithReason) },
      responses: { 200: jsonResponse(BillingProviderCard, "Webhook đã sẵn sàng"), ...errorResponses },
    }),
    async (c) => {
      const { app, provider } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "secrets");
      const { reason } = c.req.valid("json");
      return c.json(await providers.createProviderWebhook(c.env, c.var.db, appId, provider, reason, email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/providers/{provider}/check",
      request: { params: providerParams },
      responses: { 200: jsonResponse(BillingProviderCheck, "Khóa và webhook còn dùng được không"), ...errorResponses },
    }),
    async (c) => {
      const { app, provider } = c.req.valid("param");
      await staff(c, app, "view");
      return c.json(await providers.checkProvider(c.env, c.var.db, provider), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/providers/{provider}/products",
      request: { params: providerParams },
      responses: { 200: jsonResponse(z.array(BillingProduct), "Sản phẩm đang có ở cổng"), ...errorResponses },
    }),
    async (c) => {
      const { app, provider } = c.req.valid("param");
      await staff(c, app, "view");
      return c.json(await billing.listProducts(c.env, c.var.db, provider), 200);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/billing/offers/{id}/providers/{provider}",
      request: { params: linkParams, body: jsonBody(SetOfferLink) },
      responses: { 200: jsonResponse(BillingOffer, "Bản giá sau khi nối sản phẩm"), ...errorResponses },
    }),
    async (c) => {
      const { app, id, provider } = c.req.valid("param");
      // Bản đang bán thì đổi sản phẩm là đổi thứ khách mua, nên cần quyền công bố.
      const { appId, email } = await staff(c, app, "publish");
      return c.json(await offers.setOfferLink(c.env, c.var.db, appId, id, provider, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/offers/{id}/providers/{provider}/products",
      request: { params: linkParams, body: jsonBody(WithReason) },
      responses: { 200: jsonResponse(BillingOffer, "Đã tạo hai sản phẩm ở cổng và nối vào bản giá"), ...errorResponses },
    }),
    async (c) => {
      const { app, id, provider } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "publish");
      const { name } = await requireApp(c.var.db, app);
      const { reason } = c.req.valid("json");
      return c.json(await offers.createOfferProducts(c.env, c.var.db, { id: appId, name }, id, provider, reason, email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/offers",
      request: { params },
      responses: { 200: jsonResponse(z.array(BillingOffer), "Các bản giá, mới trước"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await offers.listOffers(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/offers",
      request: { params, body: jsonBody(CreateOffer) },
      responses: { 201: jsonResponse(BillingOffer, "Bản nháp"), ...errorResponses },
    }),
    async (c) => {
      const { appId, email } = await staff(c, c.req.valid("param").app, "edit");
      return c.json(await offers.createOffer(c.env, c.var.db, appId, c.req.valid("json"), email), 201);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/offers/init",
      request: { params },
      responses: { 200: jsonResponse(z.array(BillingOffer), "Có sẵn thì giữ nguyên"), ...errorResponses },
    }),
    async (c) => {
      const { appId, email } = await staff(c, c.req.valid("param").app, "edit");
      return c.json(await offers.initOffers(c.env, c.var.db, appId, email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}/billing/offers/{id}",
      request: { params: itemParams, body: jsonBody(UpdateOffer) },
      responses: { 200: jsonResponse(BillingOffer, "Bản nháp đã sửa"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "edit");
      return c.json(await offers.updateOffer(c.env, c.var.db, appId, id, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/offers/{id}/check",
      request: { params: itemParams, query: z.object({ provider: BillingProvider.optional() }) },
      responses: { 200: jsonResponse(OfferCheck, "Kết quả đối chiếu với cổng đang bán, hoặc cổng được chọn"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId } = await staff(c, app, "view");
      return c.json(await offers.checkOffer(c.env, c.var.db, appId, id, c.req.valid("query").provider), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/offers/{id}/publish",
      request: { params: itemParams, body: jsonBody(PublishOffer) },
      responses: { 200: jsonResponse(BillingOffer, "Bản đang bán"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "publish");
      return c.json(await offers.publishOffer(c.env, c.var.db, appId, id, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/billing/sales",
      request: { params, body: jsonBody(SetSales) },
      responses: { 200: jsonResponse(BillingOverview, "Sau khi đổi"), ...errorResponses },
    }),
    async (c) => {
      const { appId, email } = await staff(c, c.req.valid("param").app, "publish");
      await offers.setSales(c.env, c.var.db, appId, c.req.valid("json"), email);
      return c.json(await billing.getOverview(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/orders",
      request: { params, query: BillingOrderQuery },
      responses: { 200: jsonResponse(BillingOrderPage, "Đơn, mới trước"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.listOrders(c.env, c.var.db, appId, c.req.valid("query")), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/orders/{id}",
      request: { params: itemParams },
      responses: { 200: jsonResponse(BillingOrderDetail, "Chi tiết đơn"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId } = await staff(c, app, "view");
      return c.json(await billing.getOrder(c.env, c.var.db, appId, id), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/orders/{id}/resync",
      request: { params: itemParams, body: jsonBody(WithReason) },
      responses: { 200: jsonResponse(BillingOrderDetail, "Sau khi hỏi lại cổng"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "review");
      return c.json(await billing.resync(c.env, c.var.db, appId, id, email, c.req.valid("json").reason), 200);
    },
  )
  .openapi(
    createRoute({
      method: "put",
      path: "/apps/{app}/billing/adjustments/{id}/fee",
      request: { params: itemParams, body: jsonBody(SetDisputeFee) },
      responses: { 200: jsonResponse(BillingOrderDetail, "Đơn sau khi ghi phí tranh chấp"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "review");
      return c.json(await billing.setAdjustmentFee(c.env, c.var.db, appId, id, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/subscriptions",
      request: { params },
      responses: { 200: jsonResponse(z.array(BillingSubscription), "200 thuê bao mới nhất"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.listSubscriptions(c.env, c.var.db, appId), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/issues",
      request: { params, query: z.object({ status: BillingIssue.shape.status.default("open") }) },
      responses: { 200: jsonResponse(z.array(BillingIssue), "Việc cần nhân sự xem"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.listIssues(c.env, c.var.db, appId, c.req.valid("query").status), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/issues/{id}/resolve",
      request: { params: itemParams, body: jsonBody(ResolveIssue) },
      responses: { 200: jsonResponse(BillingIssue, "Còn `open` nghĩa là chạy lại vẫn chưa hết lỗi"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "review");
      return c.json(await billing.resolveIssue(c.env, c.var.db, appId, id, c.req.valid("json"), email), 200);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/events",
      request: { params, query: z.object({ status: BillingEvent.shape.status.optional() }) },
      responses: { 200: jsonResponse(z.array(BillingEvent), "200 sự kiện mới nhất, không kèm nội dung"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "review");
      return c.json(await billing.listEvents(c.env, c.var.db, appId, c.req.valid("query").status), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/events/{id}/retry",
      request: { params: itemParams, body: jsonBody(WithReason) },
      responses: { 200: jsonResponse(BillingEvent, "Sau khi chạy lại"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId, email } = await staff(c, app, "review");
      return c.json(await billing.rerunEvent(c.env, c.var.db, appId, id, email, c.req.valid("json").reason), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/billing/reconcile",
      request: { params, body: jsonBody(WithReason) },
      responses: { 200: jsonResponse(ReconcileResult, "`done` là false thì còn trang chưa đọc"), ...errorResponses },
    }),
    async (c) => {
      const { appId, email } = await staff(c, c.req.valid("param").app, "review");
      if (!(await loadGateways(c.env, c.var.db)).some(({ canCall }) => canCall))
        throw new AppError("service_paused", "Chưa có cổng thanh toán nào để đối soát");
      await offers.audit(c.var.db, { environment: billingEnvironment(c.env) }, { appId, actor: email, action: "reconcile", reason: c.req.valid("json").reason });
      try {
        return c.json(await reconcile(c.env, c.var.db, appId), 200);
      } catch (error) {
        console.error({ message: "manual reconcile failed", error: describeError(error) });
        throw new AppError("service_paused", "Chưa đối soát được với cổng thanh toán. Hãy thử lại.");
      }
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/billing/sales-report",
      request: { params, query: SalesQuery },
      responses: { 200: jsonResponse(SalesReport, "Tiền bán theo ngày thu"), ...errorResponses },
    }),
    async (c) => {
      const { appId } = await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.salesReport(c.env, c.var.db, appId, c.req.valid("query")), 200);
    },
  );
