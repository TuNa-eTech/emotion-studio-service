import { env, exports } from "cloudflare:workers";
import type { Entitlement, License } from "@app-hub/contracts";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { verifyAccessToken } from "../src/auth/access.ts";
import { admin, createTestApp, postAuth, publicFetch, signIn } from "./helpers.ts";

describe("đăng nhập CMS", () => {
  it("API quản trị từ chối khi chưa cấu hình Access", async () => {
    const response = await exports.Admin.fetch("http://cms/api/apps");
    expect(response.status).toBe(403);
  });

  it("chỉ nhận token đúng chữ ký, đúng ứng dụng và còn hạn", async () => {
    const teamDomain = "https://team.cloudflareaccess.com";
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256" }] });
    const sign = (aud: string, expires: string, key = privateKey) =>
      new SignJWT({ email: "editor@example.com" })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer(teamDomain)
        .setAudience(aud)
        .setExpirationTime(expires)
        .sign(key);
    const verify = async (token: Promise<string>) =>
      verifyAccessToken(await token, { teamDomain, aud: "cms", keys });

    expect(await verify(sign("cms", "1h"))).toEqual({ email: "editor@example.com" });
    const unauthorized = { code: "unauthorized" };
    await expect(verify(sign("app-khac", "1h"))).rejects.toMatchObject(unauthorized);
    await expect(verify(sign("cms", "-1h"))).rejects.toMatchObject(unauthorized);
    const stranger = (await generateKeyPair("RS256")).privateKey;
    await expect(verify(sign("cms", "1h", stranger))).rejects.toMatchObject(unauthorized);
  });
});

describe("tài khoản người dùng app", () => {
  it("app desktop đăng nhập bằng device flow rồi đọc được quyền dùng", async () => {
    const app = await createTestApp();
    const email = "nguoi-dung@example.com";
    const browser = { Authorization: `Bearer ${await signIn(email)}` };

    const code = (await (await postAuth("/device/code", { client_id: "emotion-studio" })).json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
    };
    expect(code.verification_uri).toBe(`${env.SITE_ORIGIN}/device`);
    expect((await publicFetch(`/auth/device?user_code=${code.user_code}`, { headers: browser })).status).toBe(200);
    expect((await postAuth("/device/approve", { userCode: code.user_code }, browser)).status).toBe(200);

    const token = (await (
      await postAuth("/device/token", {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id: "emotion-studio",
      })
    ).json()) as { access_token: string };
    const headers = { Authorization: `Bearer ${token.access_token}` };

    const me = await publicFetch("/v1/me", { headers });
    expect(await me.json()).toMatchObject({ email });

    const entitlement = async () =>
      (await (await publicFetch(`/v1/me/apps/${app}/entitlement`, { headers })).json()) as Entitlement;
    expect((await entitlement()).active).toBe(false);

    const license = await admin<License>("POST", `/apps/${app}/licenses`, { email, plan: "pro", expiresAt: null }, 201);
    expect(await entitlement()).toEqual({ active: true, plan: "pro", expiresAt: null });
    await admin("PATCH", `/apps/${app}/licenses/${license.id}`, { expiresAt: "2020-01-01T00:00:00Z" });
    expect((await entitlement()).active).toBe(false);

    // Đăng xuất trong app chỉ hủy phiên của app, trình duyệt vẫn đăng nhập.
    expect((await postAuth("/sign-out", {}, headers)).status).toBe(200);
    expect((await publicFetch("/v1/me", { headers })).status).toBe(401);
    expect((await publicFetch("/v1/me", { headers: browser })).status).toBe(200);
  });

  it("từ chối app lạ và yêu cầu chưa đăng nhập", async () => {
    expect((await postAuth("/device/code", { client_id: "app-la" })).status).toBe(400);
    expect((await publicFetch("/v1/me")).status).toBe(401);
  });
});
