import { FirebaseSignIn } from "@app-hub/contracts";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";

const PROVIDER_ID = "firebase";

/** Khóa công khai Google dùng để ký ID token của mọi project Firebase. */
const keys = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

async function verifyIdToken(idToken: string, projectId: string): Promise<JWTPayload & { sub: string }> {
  try {
    const { payload } = await jwtVerify(idToken, keys, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "iat", "exp"],
    });
    if (payload.sub) return { ...payload, sub: payload.sub };
  } catch (error) {
    console.warn({ message: "firebase token rejected", error: error instanceof Error ? error.message : String(error) });
  }
  throw new APIError("UNAUTHORIZED", { code: "INVALID_FIREBASE_TOKEN", message: "Phiên Firebase không hợp lệ hoặc đã hết hạn" });
}

/**
 * Đổi ID token của Firebase lấy phiên đăng nhập của API. Firebase chỉ chứng minh danh tính;
 * phiên, device flow, license và credit vẫn theo bảng `user` trong D1.
 */
export const firebaseSignIn = (projectId: string) =>
  ({
    id: "firebase-sign-in",
    endpoints: {
      signInFirebase: createAuthEndpoint("/sign-in/firebase", { method: "POST", body: FirebaseSignIn }, async (ctx) => {
        if (!projectId) {
          throw new APIError("FORBIDDEN", {
            code: "FIREBASE_NOT_CONFIGURED",
            message: "Chưa cấu hình Firebase trong config/environments.ts",
          });
        }
        const { sub, email, email_verified, name, picture } = await verifyIdToken(ctx.body.idToken, projectId);
        // Tài khoản được nối theo email. Nhận email chưa xác minh thì ai cũng có thể đăng ký
        // Firebase bằng email của người khác rồi vào tài khoản của họ.
        if (typeof email !== "string" || !email || email_verified !== true) {
          throw new APIError("FORBIDDEN", { code: "EMAIL_NOT_VERIFIED", message: "Email chưa được xác minh" });
        }

        const result = await handleOAuthUserInfo(ctx, {
          userInfo: {
            id: sub,
            email: email.toLowerCase(),
            emailVerified: true,
            name: typeof name === "string" ? name : "",
            ...(typeof picture === "string" && { image: picture }),
          },
          account: { providerId: PROVIDER_ID, accountId: sub },
        });
        if (!result.data) {
          console.error({ message: "firebase sign-in failed", error: result.error });
          throw new APIError("UNAUTHORIZED", { code: "FIREBASE_SIGN_IN_FAILED", message: "Không đăng nhập được" });
        }
        await setSessionCookie(ctx, result.data);
        const { id, email: accountEmail, name: accountName } = result.data.user;
        return ctx.json({ user: { id, email: accountEmail, name: accountName } });
      }),
    },
  }) satisfies BetterAuthPlugin;
