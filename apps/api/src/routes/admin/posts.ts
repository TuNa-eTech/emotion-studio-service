import { CreatePost, Id, Post, Slug, UpdatePost } from "@app-hub/contracts";
import { createRoute, z } from "@hono/zod-openapi";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { requireApp } from "../../services/apps.ts";
import { createPost, deletePost, getPost, listPosts, updatePost } from "../../services/posts.ts";

const params = z.object({ app: Slug });
const postParams = params.extend({ id: Id });

export const postRoutes = createRouter()
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/posts",
      request: { params },
      responses: { 200: jsonResponse(z.array(Post), "Danh sách bài"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await listPosts(c.var.db, app.id), 200);
    },
  )
  .openapi(
    createRoute({
      method: "post",
      path: "/apps/{app}/posts",
      request: { params, body: jsonBody(CreatePost) },
      responses: { 201: jsonResponse(Post, "Đã tạo bản nháp"), ...errorResponses },
    }),
    async (c) => {
      const app = await requireApp(c.var.db, c.req.valid("param").app);
      return c.json(await createPost(c.var.db, app.id, c.req.valid("json")), 201);
    },
  )
  .openapi(
    createRoute({
      method: "get",
      path: "/apps/{app}/posts/{id}",
      request: { params: postParams },
      responses: { 200: jsonResponse(Post, "Bài viết"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await getPost(c.var.db, app.id, id), 200);
    },
  )
  .openapi(
    createRoute({
      method: "patch",
      path: "/apps/{app}/posts/{id}",
      request: { params: postParams, body: jsonBody(UpdatePost) },
      responses: { 200: jsonResponse(Post, "Đã lưu"), ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      return c.json(await updatePost(c.var.db, app.id, id, c.req.valid("json")), 200);
    },
  )
  .openapi(
    createRoute({
      method: "delete",
      path: "/apps/{app}/posts/{id}",
      request: { params: postParams },
      responses: { 204: { description: "Đã xóa" }, ...errorResponses },
    }),
    async (c) => {
      const { app: slug, id } = c.req.valid("param");
      const app = await requireApp(c.var.db, slug);
      await deletePost(c.var.db, app.id, id);
      return c.body(null, 204);
    },
  );
