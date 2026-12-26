import {
  BillingEvent,
  BillingIssue,
  BillingOffer,
  BillingOrderDetail,
  BillingOrderPage,
  BillingOrderQuery,
  BillingOverview,
  BillingSubscription,
  CreateOffer,
  Id,
  OfferCheck,
  PolarProduct,
  PublishOffer,
  ReconcileResult,
  ResolveIssue,
  SalesQuery,
  SalesReport,
  SetDisputeFee,
  SetSales,
  Slug,
  UpdateOffer,
  WithReason,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { AppError } from "../../lib/errors.ts";
import { type AppEnv, createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import * as billing from "../../services/billing/admin.ts";
import * as offers from "../../services/billing/offers.ts";
import { describePolarError } from "../../services/billing/polar.ts";
import { reconcile } from "../../services/billing/reconcile.ts";

export type StaffRole = "view" | "edit" | "publish" | "review";
type Authorize = (env: Env, email: string, appId: string, role: StaffRole) => void;

/** Chưa nối bảng phân quyền thì production từ chối hết, chứ không cho mọi nhân sự sửa giá. */
let authorize: Authorize = (env) => {
  if (env.ENVIRONMENT === "production") throw new AppError("forbidden", "Chưa cấu hình quyền cho phần thanh toán");
};
export function bindBillingRoles(check: Authorize): void {
  authorize = check;
}

const params = z.object({ app: Slug });
const itemParams = params.extend({ id: Id });

async function staff(c: Context<AppEnv>, slug: string, role: StaffRole) {
  const { email } = c.var.admin;
  const app = await requireApp(c.var.db, slug);
  authorize(c.env, email, app.id, role);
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
      path: "/apps/{app}/billing/polar-products",
      request: { params },
      responses: { 200: jsonResponse(z.array(PolarProduct), "Sản phẩm trên Polar"), ...errorResponses },
    }),
    async (c) => {
      await staff(c, c.req.valid("param").app, "view");
      return c.json(await billing.listProducts(c.env), 200);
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
      request: { params: itemParams },
      responses: { 200: jsonResponse(OfferCheck, "Kết quả đối chiếu với Polar"), ...errorResponses },
    }),
    async (c) => {
      const { app, id } = c.req.valid("param");
      const { appId } = await staff(c, app, "view");
      return c.json(await offers.checkOffer(c.env, c.var.db, appId, id), 200);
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
      responses: { 200: jsonResponse(BillingOrderDetail, "Sau khi hỏi lại Polar"), ...errorResponses },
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
      await staff(c, c.req.valid("param").app, "review");
      return c.json(await billing.listEvents(c.env, c.var.db, c.req.valid("query").status), 200);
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
      const config = offers.requireConfig(c.env);
      if (!config.accessToken) throw new AppError("service_paused", "Chưa có token để đối soát với Polar");
      await offers.audit(c.var.db, config, { appId, actor: email, action: "reconcile", reason: c.req.valid("json").reason });
      try {
        return c.json(await reconcile(c.env, c.var.db), 200);
      } catch (error) {
        console.error({ message: "manual reconcile failed", error: describePolarError(error) });
        throw new AppError("service_paused", "Chưa đối soát được với Polar. Hãy thử lại.");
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
