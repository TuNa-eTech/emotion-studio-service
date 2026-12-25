import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { createPublicApp } from "../src/routes/public/index.ts";

const adminApp = createAdminApp(async () => ({ email: "editor@example.com" }));
const publicApp = createPublicApp();

async function call(app: typeof adminApp, path: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await app.fetch(new Request(new URL(path, env.API_ORIGIN), init), env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export const publicFetch = (path: string, init?: RequestInit) => call(publicApp, path, init);
export const adminFetch = (path: string, init?: RequestInit) => call(adminApp, path, init);

/** Gọi API quản trị bằng JSON, kiểm tra mã trạng thái và trả về nội dung. */
export async function admin<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await adminFetch(`/api${path}`, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(status);
  return (text ? JSON.parse(text) : undefined) as T;
}

export async function createTestApp(): Promise<string> {
  const slug = `app-${crypto.randomUUID()}`;
  await admin("POST", "/apps", { slug, name: "App thử", tagline: "" }, 201);
  return slug;
}

export const postAuth = (path: string, body: unknown, headers: HeadersInit = {}) =>
  publicFetch(`/auth${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Origin: env.SITE_ORIGIN, ...headers },
  });

/** Đăng nhập bằng mã email và trả về Bearer token. */
export async function signIn(email: string): Promise<string> {
  const send = vi.spyOn(env.EMAIL, "send").mockResolvedValue({ messageId: "test" });
  try {
    expect((await postAuth("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
    const message = send.mock.calls[0]?.[0] as unknown as { subject: string };
    const otp = message.subject.slice(0, 6);
    const response = await postAuth("/sign-in/email-otp", { email, otp });
    expect(response.status).toBe(200);
    return response.headers.get("set-auth-token") ?? "";
  } finally {
    send.mockRestore();
  }
}

async function sha256(content: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", content);
  return new Uint8Array(digest).toHex();
}

export async function startUpload(app: string, text: string, declaredSize?: number, contentType = "application/zip") {
  const content = new TextEncoder().encode(text);
  const size = declaredSize ?? content.length;
  const upload = await admin<{ fileId: string }>(
    "POST",
    `/apps/${app}/files`,
    { filename: "Bản cài.zip", contentType, size, sha256: await sha256(content) },
    201,
  );
  const response = await adminFetch(`/api/apps/${app}/files/${upload.fileId}/parts/1`, {
    method: "PUT",
    body: content,
    headers: { "Content-Length": String(content.length) },
  });
  expect(response.status).toBe(200);
  return { fileId: upload.fileId, parts: [await response.json()] };
}

export async function uploadFile(app: string, content: string, contentType?: string): Promise<string> {
  const { fileId, parts } = await startUpload(app, content, undefined, contentType);
  await admin("POST", `/apps/${app}/files/${fileId}/complete`, { parts });
  return fileId;
}
