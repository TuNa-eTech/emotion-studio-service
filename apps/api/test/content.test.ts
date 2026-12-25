import type { Post, Template } from "@app-hub/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, adminFetch, createTestApp, publicFetch, uploadFile } from "./helpers.ts";

let app: string;
beforeEach(async () => {
  app = await createTestApp();
});

describe("mẫu", () => {
  it("chỉ công bố khi có biến thể, rồi hiện ở API công khai kèm file", async () => {
    const input = { slug: "tieu-de", name: "Tiêu đề", description: "", category: "Chữ" };
    const template = await admin<Template>("POST", `/apps/${app}/templates`, input, 201);
    const path = `/apps/${app}/templates/${template.id}`;
    await admin("PATCH", path, { status: "published" }, 422);

    const fileId = await uploadFile(app, "{}");
    await admin("PUT", `${path}/variants/mint`, { name: "Mint", fileId });
    await admin("PATCH", path, { status: "published" });

    const [published] = (await (await publicFetch(`/v1/apps/${app}/templates`)).json()) as Template[];
    expect(published?.variants.map((variant) => [variant.slug, variant.file.id])).toEqual([["mint", fileId]]);
  });
});

describe("bài viết", () => {
  const input = { kind: "blog", slug: "xin-chao", title: "Xin chào", excerpt: "", body: "# Chào" };

  it("giữ ngày đăng đầu tiên khi gỡ rồi đăng lại", async () => {
    const post = await admin<Post>("POST", `/apps/${app}/posts`, input, 201);
    const path = `/apps/${app}/posts/${post.id}`;
    const first = await admin<Post>("PATCH", path, { status: "published" });
    await admin("PATCH", path, { status: "draft" });
    expect(await (await publicFetch(`/v1/apps/${app}/posts?kind=blog`)).json()).toEqual([]);
    const again = await admin<Post>("PATCH", path, { status: "published" });
    expect(again.publishedAt).toBe(first.publishedAt);
  });

  it("không đọc được bài qua app khác", async () => {
    const post = await admin<Post>("POST", `/apps/${app}/posts`, input, 201);
    await admin("GET", `/apps/${await createTestApp()}/posts/${post.id}`, undefined, 404);
  });

  it("từ chối thân yêu cầu không phải JSON thay vì bỏ qua kiểm tra", async () => {
    const response = await adminFetch(`/api/apps/${app}/posts`, { method: "POST", body: JSON.stringify(input) });
    expect(response.status).toBe(400);
  });
});

it("tài liệu OpenAPI có các kiểu dùng chung và không lộ route quản trị", async () => {
  const document = (await (await publicFetch("/openapi.json")).json()) as {
    paths: Record<string, unknown>;
    components: { schemas: Record<string, unknown> };
  };
  expect(Object.keys(document.components.schemas)).toEqual(expect.arrayContaining(["Release", "Template", "ApiError"]));
  expect(Object.keys(document.paths).every((path) => path.startsWith("/v1/"))).toBe(true);
});
