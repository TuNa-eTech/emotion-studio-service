import { App, Channel, Platform, Post, PostKind, Release, Slug, Template } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { notFound } from "../../lib/errors.ts";
import { createRouter, errorResponses, jsonResponse } from "../../lib/http.ts";
import { requireApp, toApp } from "../../services/apps.ts";
import { listPublishedPosts } from "../../services/posts.ts";
import { latestRelease, listPublishedReleases } from "../../services/releases.ts";
import { listPublishedTemplates } from "../../services/templates.ts";

const params = z.object({ app: Slug });
const channelQuery = z.object({ channel: Channel.default("stable") });

/** Nội dung đã công bố, ai cũng đọc được. Landing và app desktop dùng phần này. */
export const contentRoutes = createRouter();

contentRoutes.use(async (c, next) => {
  await next();
  if (c.res.ok) c.res.headers.set("Cache-Control", "public, max-age=60");
});

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}",
    tags: ["Nội dung"],
    summary: "Thông tin app",
    request: { params },
    responses: { 200: jsonResponse(App, "App"), ...errorResponses },
  }),
  async (c) => c.json(toApp(await requireApp(c.var.db, c.req.valid("param").app)), 200),
);

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/releases",
    tags: ["Phát hành"],
    summary: "Các bản đã công bố, mới nhất trước",
    request: { params, query: channelQuery },
    responses: { 200: jsonResponse(z.array(Release), "Danh sách bản phát hành"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await listPublishedReleases(c.var.db, app.id, c.req.valid("query").channel, c.env.API_ORIGIN), 200);
  },
);

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/releases/latest",
    tags: ["Phát hành"],
    summary: "Bản mới nhất, để app kiểm tra cập nhật",
    request: { params, query: channelQuery },
    responses: { 200: jsonResponse(Release, "Bản phát hành"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await latestRelease(c.var.db, app.id, c.req.valid("query").channel, c.env.API_ORIGIN), 200);
  },
);

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/download/{platform}",
    tags: ["Phát hành"],
    summary: "Link tải cố định, luôn chuyển tới bản mới nhất",
    request: { params: params.extend({ platform: Platform }), query: channelQuery },
    responses: { 302: { description: "Chuyển tới file cài đặt" }, ...errorResponses },
  }),
  async (c) => {
    const { app: slug, platform } = c.req.valid("param");
    const app = await requireApp(c.var.db, slug);
    const release = await latestRelease(c.var.db, app.id, c.req.valid("query").channel, c.env.API_ORIGIN, platform);
    const asset = release.assets.find((candidate) => candidate.platform === platform);
    if (!asset) throw notFound(`file cài đặt cho ${platform}`);
    return c.redirect(asset.file.url, 302);
  },
);

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/templates",
    tags: ["Catalog"],
    summary: "Mẫu đã công bố",
    request: { params },
    responses: { 200: jsonResponse(z.array(Template), "Danh sách mẫu"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await listPublishedTemplates(c.var.db, app.id, c.env.API_ORIGIN), 200);
  },
);

contentRoutes.openapi(
  createRoute({
    method: "get",
    path: "/apps/{app}/posts",
    tags: ["Nội dung"],
    summary: "Bài viết đã công bố",
    request: { params, query: z.object({ kind: PostKind }) },
    responses: { 200: jsonResponse(z.array(Post), "Danh sách bài"), ...errorResponses },
  }),
  async (c) => {
    const app = await requireApp(c.var.db, c.req.valid("param").app);
    return c.json(await listPublishedPosts(c.var.db, app.id, c.req.valid("query").kind), 200);
  },
);
