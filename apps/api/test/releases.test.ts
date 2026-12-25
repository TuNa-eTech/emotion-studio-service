import type { Release } from "@app-hub/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, createTestApp, publicFetch, startUpload, uploadFile } from "./helpers.ts";

let app: string;
beforeEach(async () => {
  app = await createTestApp();
});

const createRelease = (version: string, channel = "stable") =>
  admin<Release>("POST", `/apps/${app}/releases`, { version, channel, changelog: "- Mới" }, 201);

async function publish(version: string, content: string): Promise<Release> {
  const release = await createRelease(version);
  const fileId = await uploadFile(app, content);
  await admin("PUT", `/apps/${app}/releases/${release.id}/assets/macos-arm64`, { fileId });
  return admin<Release>("PATCH", `/apps/${app}/releases/${release.id}`, { status: "published" });
}

describe("bản phát hành", () => {
  it("bản nháp không lộ ra API công khai", async () => {
    await createRelease("1.0.0");
    expect((await publicFetch(`/v1/apps/${app}/releases/latest`)).status).toBe(404);
    expect(await (await publicFetch(`/v1/apps/${app}/releases`)).json()).toEqual([]);
  });

  it("không công bố được khi chưa có file", async () => {
    const release = await createRelease("1.0.0");
    await admin("PATCH", `/apps/${app}/releases/${release.id}`, { status: "published" }, 422);
  });

  it("link tải cố định trỏ tới đúng nội dung của bản mới nhất", async () => {
    await publish("1.0.0", "cũ");
    await publish("1.1.0", "moi");
    const redirect = await publicFetch(`/v1/apps/${app}/download/macos-arm64`, { redirect: "manual" });
    expect(redirect.status).toBe(302);
    const file = await publicFetch(redirect.headers.get("Location") ?? "");
    expect(file.headers.get("Content-Disposition")).toContain("attachment");
    expect(await file.text()).toBe("moi");
  });

  it("phiên bản từng công bố thì không đổi file hay xóa được, kể cả khi đã gỡ", async () => {
    const release = await publish("1.0.0", "abc");
    await admin("PATCH", `/apps/${app}/releases/${release.id}`, { status: "draft" });
    const fileId = await uploadFile(app, "khác");
    await admin("PUT", `/apps/${app}/releases/${release.id}/assets/macos-arm64`, { fileId }, 422);
    await admin("DELETE", `/apps/${app}/releases/${release.id}`, undefined, 422);
  });

  it("từ chối số phiên bản trùng và sai dạng", async () => {
    await createRelease("1.0.0");
    const body = { version: "1.0.0", channel: "beta", changelog: "" };
    await admin("POST", `/apps/${app}/releases`, body, 409);
    await admin("POST", `/apps/${app}/releases`, { ...body, version: "v1" }, 400);
  });
});

describe("file", () => {
  it("từ chối file nhận được khác dung lượng khai báo", async () => {
    const { fileId, parts } = await startUpload(app, "abc", 99);
    await admin("POST", `/apps/${app}/files/${fileId}/complete`, { parts }, 422);
    expect((await publicFetch(`/files/${fileId}/x`)).status).toBe(404);
  });

  it("không gắn được file của app khác hoặc file chưa tải xong", async () => {
    const release = await createRelease("1.0.0");
    const path = `/apps/${app}/releases/${release.id}/assets/macos-arm64`;
    const { fileId: unfinished } = await startUpload(app, "abc");
    await admin("PUT", path, { fileId: unfinished }, 404);
    const foreign = await uploadFile(await createTestApp(), "abc");
    await admin("PUT", path, { fileId: foreign }, 404);
  });

  it("hỗ trợ tải tiếp và ETag", async () => {
    const url = `/files/${await uploadFile(app, "0123456789")}/x`;
    const middle = await publicFetch(url, { headers: { Range: "bytes=2-4" } });
    expect(middle.status).toBe(206);
    expect(middle.headers.get("Content-Range")).toBe("bytes 2-4/10");
    expect(await middle.text()).toBe("234");
    const suffix = await publicFetch(url, { headers: { Range: "bytes=-3" } });
    expect(suffix.headers.get("Content-Range")).toBe("bytes 7-9/10");
    expect(await suffix.text()).toBe("789");
    const etag = middle.headers.get("ETag") ?? "";
    expect((await publicFetch(url, { headers: { "If-None-Match": etag } })).status).toBe(304);
  });
});
