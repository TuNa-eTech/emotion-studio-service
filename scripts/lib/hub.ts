import { createHash } from "node:crypto";
import type {
  App,
  CreateApp,
  CreatePost,
  CreateRelease,
  CreateTemplate,
  License,
  Post,
  Release,
  StoredFile,
  Template,
  Upload,
  UploadedPart,
  User,
} from "../../packages/contracts/src/index.ts";
import type { Environment } from "../../config/environments.ts";

export const APP = "emotion-studio";
export const TESTER = "tester@localhost.test";
/** Mã cố định của môi trường development, xem apps/api/src/auth/user.ts. */
const OTP = "000000";

export type Hub = ReturnType<typeof createHub>;

/** Gọi hệ thống đúng như người dùng: quản trị đi qua CMS, đăng nhập đi từ landing sang API. */
export function createHub({ apiOrigin, cmsOrigin, siteOrigin }: Environment) {
  async function json<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const text = await response.text();
    if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${url} trả về ${response.status}: ${text}`);
    return JSON.parse(text) as T;
  }
  const withBody = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...headers },
  });

  const admin = <T>(method: string, path: string, body?: unknown) =>
    json<T>(`${cmsOrigin}/api${path}`, body === undefined ? { method } : withBody(method, body));
  const api = <T>(path: string, token?: string) =>
    json<T>(`${apiOrigin}${path}`, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
  const auth = <T>(path: string, body: unknown, token?: string) =>
    json<T>(
      `${apiOrigin}/auth${path}`,
      withBody("POST", body, { Origin: siteOrigin, ...(token && { Authorization: `Bearer ${token}` }) }),
    );

  async function upload(filename: string, content: Uint8Array<ArrayBuffer>, contentType: string): Promise<StoredFile> {
    const sha256 = createHash("sha256").update(content).digest("hex");
    const files = `/apps/${APP}/files`;
    const { fileId, partSize } = await admin<Upload>("POST", files, { filename, contentType, size: content.length, sha256 });
    const parts: UploadedPart[] = [];
    for (let offset = 0; offset < content.length; offset += partSize) {
      const url = `${cmsOrigin}/api${files}/${fileId}/parts/${parts.length + 1}`;
      parts.push(await json(url, { method: "PUT", body: content.subarray(offset, offset + partSize) }));
    }
    return admin("POST", `${files}/${fileId}/complete`, { parts });
  }

  async function signIn(email: string): Promise<string> {
    await auth("/email-otp/send-verification-otp", { email, type: "sign-in" });
    return (await auth<{ token: string }>("/sign-in/email-otp", { email, otp: OTP })).token;
  }

  return { admin, api, auth, upload, signIn };
}

/** Nạp dữ liệu mẫu. App đã có thì giữ nguyên dữ liệu và chỉ đăng nhập lại. Trả về Bearer token của người dùng mẫu. */
export async function seed(hub: Hub, installer: Uint8Array<ArrayBuffer>): Promise<string> {
  const token = await hub.signIn(TESTER);
  const apps = await hub.admin<App[]>("GET", "/apps");
  if (apps.some(({ slug }) => slug === APP)) return token;

  const base = `/apps/${APP}`;
  const create = <T>(path: string, body: unknown) => hub.admin<T>("POST", path, body);
  const publish = (path: string) => hub.admin("PATCH", path, { status: "published" });

  await create("/apps", { slug: APP, name: "Emotion Studio", tagline: "Dựng video bằng chat và timeline" } satisfies CreateApp);

  const release = { version: "0.1.0", channel: "stable", changelog: "- Bản mẫu đầu tiên" } satisfies CreateRelease;
  const { id: releaseId } = await create<Release>(`${base}/releases`, release);
  const dmg = await hub.upload("EmotionStudio-0.1.0-arm64.dmg", installer, "application/x-apple-diskimage");
  await hub.admin("PUT", `${base}/releases/${releaseId}/assets/macos-arm64`, { fileId: dmg.id });
  await publish(`${base}/releases/${releaseId}`);
  await create(`${base}/releases`, { version: "0.2.0", channel: "beta", changelog: "- Bản nháp mẫu" } satisfies CreateRelease);

  const template = { slug: "tieu-de-mau", name: "Tiêu đề mẫu", description: "Mẫu để thử", category: "Tiêu đề" } satisfies CreateTemplate;
  const { id: templateId } = await create<Template>(`${base}/templates`, template);
  const project = await hub.upload("tieu-de-mau.json", new TextEncoder().encode("{}"), "application/json");
  await hub.admin("PUT", `${base}/templates/${templateId}/variants/ngang`, { name: "Ngang 16:9", fileId: project.id });
  await publish(`${base}/templates/${templateId}`);

  const posts: CreatePost[] = [
    { kind: "blog", slug: "bai-mau", title: "Bài viết mẫu", excerpt: "Bài để thử giao diện", body: "## Mở đầu\n\nNội dung **mẫu**." },
    { kind: "faq", slug: "cau-hoi-mau", title: "Câu hỏi mẫu?", excerpt: "", body: "Câu trả lời mẫu." },
  ];
  for (const post of posts) await publish(`${base}/posts/${(await create<Post>(`${base}/posts`, post)).id}`);

  await create<License>(`${base}/licenses`, { email: TESTER, plan: "pro", expiresAt: null });
  await create(`${base}/credits/grants`, { requestKey: crypto.randomUUID(), email: TESTER, amount: 10_000, note: "Dữ liệu mẫu" });
  await hub.api<User>("/v1/me", token);
  return token;
}
