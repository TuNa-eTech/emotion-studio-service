import {
  BillingOffers,
  BillingPlans,
  CheckoutSession,
  CheckoutState,
  ClientProviders,
  clientProviders,
  CreateCheckout,
  Id,
  PortalSession,
  Slug,
} from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { caller } from "./caller.ts";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { createCheckout, createPortal, getCheckout } from "../../services/billing/checkouts.ts";
import { requireApp } from "../../services/apps.ts";
import { getOffers, getPlans } from "../../services/billing/offers.ts";

/** Mua Pro và nạp credit của người đang đăng nhập. Giá và số credit luôn do máy chủ quyết định. */
export const billingRoutes = createRouter();

const security = [{ bearer: [] }];
const params = z.object({ app: Slug });
const noStore = { "Cache-Control": "no-store" };
const providersNote =
  "`providers` là các cổng thanh toán app mở được, cách nhau bằng dấu phẩy, ví dụ `polar,dodo`. Bỏ trống thì hiểu là chỉ `polar`.";

billingRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/billing/plans",
    tags: ["Thanh toán"],
    summary: "Giá công khai",
    description: "Dùng cho trang bán hàng. `onSale` là false thì chưa mở bán cho mọi người.",
    request: { params },
    responses: { 200: jsonResponse(BillingPlans, "Giá và cổng đang bán"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await getPlans(c.env, c.var.db, app.id), 200, { "Cache-Control": "public, max-age=60" });
  },
);
billingRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/billing/offers",
    tags: ["Thanh toán"],
    summary: "Giá đang bán",
    description: providersNote,
    security,
    request: { params, query: ClientProviders },
    responses: { 200: jsonResponse(BillingOffers, "Giá. `enabled` là false thì ẩn nút mua."), ...errorResponses },
  }),
  async (c) => {
    const { app, user } = await caller(c, c.req.valid("param").app);
    return c.json(await getOffers(c.env, c.var.db, app.id, user.id, clientProviders(c.req.valid("query").providers)), 200, noStore);
  },
);

billingRoutes.openapi(
  createRoute({
    method: "post",
    path: "/me/apps/{app}/billing/checkouts",
    tags: ["Thanh toán"],
    summary: "Mở trang thanh toán",
    description: `Gửi lại cùng \`requestKey\` và cùng nội dung thì nhận lại đúng phiên cũ, không tạo phiên thứ hai. ${providersNote}`,
    security,
    request: { params, query: ClientProviders, body: jsonBody(CreateCheckout) },
    responses: { 200: jsonResponse(CheckoutSession, "Phiên thanh toán. Mở `url` bằng trình duyệt."), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    const providers = clientProviders(c.req.valid("query").providers);
    return c.json(await createCheckout(c.env, c.var.db, app, user, c.req.valid("json"), providers), 200, noStore);
  },
);

billingRoutes.openapi(
  createRoute({
    method: "get",
    path: "/me/apps/{app}/billing/checkouts/{id}",
    tags: ["Thanh toán"],
    summary: "Trạng thái phiên thanh toán",
    description: "Chỉ `paid` mới có nghĩa là đã cấp quyền và credit. Trình duyệt quay về chưa chứng minh điều gì.",
    security,
    request: { params: params.extend({ id: Id }) },
    responses: { 200: jsonResponse(CheckoutState, "Trạng thái"), ...errorResponses },
  }),
  async (c) => {
    const { app: slug, id } = c.req.valid("param");
    const { user, app } = await caller(c, slug);
    return c.json(await getCheckout(c.env, c.var.db, app.id, user.id, id), 200, noStore);
  },
);

billingRoutes.openapi(
  createRoute({
    method: "post",
    path: "/me/apps/{app}/billing/portal",
    tags: ["Thanh toán"],
    summary: "Mở trang quản lý thuê bao",
    description: providersNote,
    security,
    request: { params, query: ClientProviders },
    responses: { 200: jsonResponse(PortalSession, "Địa chỉ dùng trong thời gian ngắn"), ...errorResponses },
  }),
  async (c) => {
    const { user, app } = await caller(c, c.req.valid("param").app);
    const providers = clientProviders(c.req.valid("query").providers);
    return c.json(await createPortal(c.env, c.var.db, app.id, user.id, providers), 200, noStore);
  },
);
