import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, createTestApp, postAuth, publicFetch, signIn } from "./helpers.ts";

const PROJECT = "firebase-test";

const GOOGLE_KEYS = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

// Trả khóa tạo trong test thay cho khóa của Google; phần tải khóa và kiểm tra chữ ký vẫn là code thật.
let privateKey: CryptoKey;
beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const keys = [{ ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "test" }];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== GOOGLE_KEYS) throw new Error(`Test không được gọi ra ngoài: ${url}`);
    return Response.json({ keys });
  });
});
afterAll(() => vi.restoreAllMocks());

interface Overrides {
  claims?: Record<string, unknown>;
  project?: string;
  issuer?: string;
  expires?: string;
  key?: CryptoKey;
}

const idToken = (uid: string, email: string, options: Overrides = {}) =>
  new SignJWT({ email, email_verified: true, name: "Người dùng Firebase", ...options.claims })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .setSubject(uid)
    .setIssuedAt()
    .setIssuer(options.issuer ?? `https://securetoken.google.com/${options.project ?? PROJECT}`)
    .setAudience(options.project ?? PROJECT)
    .setExpirationTime(options.expires ?? "1h")
    .sign(options.key ?? privateKey);

const exchange = async (token: Promise<string>) => postAuth("/sign-in/firebase", { idToken: await token });

const me = async (token: string) =>
  (await (await publicFetch("/v1/me", { headers: { Authorization: `Bearer ${token}` } })).json()) as {
    id: string;
    email: string;
    name: string;
  };

const sessionOf = (response: Response) => response.headers.get("set-auth-token") ?? "";

describe("đăng nhập qua Firebase", () => {
  it("landing đọc và kết thúc phiên web bằng cookie mà không cần mã thiết bị", async () => {
    const email = "landing@example.com";
    const response = await exchange(idToken("uid-landing", email));
    const headers = { Cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
    const session = async () => (await publicFetch("/auth/get-session", { headers })).json();
    expect(await session()).toMatchObject({
      user: { email },
      session: { expiresAt: expect.any(String) },
    });
    expect((await postAuth("/sign-out", {}, headers)).status).toBe(200);
    expect(await session()).toBeNull();
  });

  it("hồ sơ web chỉ đọc gói và số dư của chủ phiên hiện tại", async () => {
    const app = await createTestApp();
    const email = "profile@example.com";
    const browser = async (uid: string, address: string) => {
      const response = await exchange(idToken(uid, address));
      const headers = { Cookie: (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "" };
      return (path: string) => publicFetch(`/v1/me${path}`, { headers });
    };
    const owner = await browser("profile", email);
    const other = await browser("other-profile", "other-profile@example.com");
    const expiresAt = "2099-01-01T00:00:00.000Z";
    await admin("POST", `/apps/${app}/licenses`, { email, plan: "pro", expiresAt }, 201);
    await admin("POST", `/apps/${app}/credits/grants`, { requestKey: crypto.randomUUID(), email, amount: 120, note: "Thử" });

    const plan = `/apps/${app}/entitlement`;
    const balance = `/apps/${app}/credits`;
    expect(await (await owner("")).json()).toMatchObject({ email, name: "Người dùng Firebase" });
    expect(await (await owner(plan)).json()).toEqual({ active: true, plan: "pro", expiresAt });
    expect(await (await owner(balance)).json()).toEqual({ balance: 120 });
    expect(await (await other(plan)).json()).toEqual({ active: false, plan: null, expiresAt: null });
    expect(await (await other(balance)).json()).toEqual({ balance: 0 });
    for (const path of ["", plan, balance]) {
      expect((await owner(path)).headers.get("cache-control")).toBe("no-store");
      expect((await publicFetch(`/v1/me${path}`)).status).toBe(401);
    }
  });

  it("tạo tài khoản, đặt cookie và duyệt được app desktop", async () => {
    const response = await exchange(idToken("uid-moi", "Moi@Example.com"));
    expect(response.status).toBe(200);
    const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("session_token=");

    const client_id = "emotion-studio";
    const code = (await (await postAuth("/device/code", { client_id })).json()) as {
      device_code: string;
      user_code: string;
    };
    const headers = { Cookie: cookie };
    expect((await publicFetch(`/auth/device?user_code=${code.user_code}`, { headers })).status).toBe(200);
    expect((await postAuth("/device/approve", { userCode: code.user_code }, headers)).status).toBe(200);
    const token = (await (
      await postAuth("/device/token", {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id,
      })
    ).json()) as { access_token: string };
    expect(await me(token.access_token)).toMatchObject({ email: "moi@example.com", name: "Người dùng Firebase" });
  });

  it("cùng email thì vào đúng tài khoản đã có, lần sau nhận ra theo uid", async () => {
    const email = "tai-khoan-cu@example.com";
    const existing = await me(await signIn(email));
    expect((await me(sessionOf(await exchange(idToken("uid-cu", email))))).id).toBe(existing.id);

    const changed = await exchange(idToken("uid-cu", "email-moi@example.com"));
    expect((await me(sessionOf(changed))).id).toBe(existing.id);
  });

  it("không cho email chưa xác minh vào tài khoản của người khác", async () => {
    const email = "nan-nhan@example.com";
    await signIn(email);
    for (const claims of [{ email_verified: false }, { email_verified: undefined }, { email: undefined }]) {
      const response = await exchange(idToken("uid-ke-gian", email, { claims }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("từ chối token sai chữ ký, sai project hoặc hết hạn", async () => {
    const email = "la@example.com";
    const stranger = (await generateKeyPair("RS256")).privateKey;
    const rejected: Overrides[] = [
      { key: stranger },
      { project: "project-khac" },
      { issuer: "https://securetoken.google.com/project-khac" },
      { expires: "-1h" },
    ];
    for (const options of rejected) {
      expect((await exchange(idToken("uid-la", email, options))).status).toBe(401);
    }
    expect((await exchange(Promise.resolve("khong-phai-jwt"))).status).toBe(401);
  });
});
