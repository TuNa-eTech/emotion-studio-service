import type { User } from "@app-hub/contracts";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { bearer, deviceAuthorization, emailOTP } from "better-auth/plugins";
import { createDb } from "../db/client.ts";
import * as schema from "../db/schema/index.ts";
import { AppError } from "../lib/errors.ts";
import { firebaseSignIn } from "./firebase.ts";

/** Ứng dụng được phép xin đăng nhập bằng device flow. Thêm app mới thì thêm ở đây. */
const DEVICE_CLIENTS = new Set(["emotion-studio"]);

const OTP_MINUTES = 10;

/** Ở máy local mã luôn là số này, để người và agent đăng nhập được mà không phải đọc log. */
const DEVELOPMENT_OTP = "000000";

async function sendOtp(env: Env, email: string, otp: string): Promise<void> {
  if (env.ENVIRONMENT === "development") {
    console.log(`Mã đăng nhập của ${email}: ${otp}`);
    return;
  }
  await env.EMAIL.send({
    from: env.EMAIL_FROM,
    to: email,
    subject: `${otp} là mã đăng nhập của bạn`,
    text: `Mã đăng nhập: ${otp}\n\nMã có hiệu lực ${OTP_MINUTES} phút. Nếu bạn không yêu cầu, hãy bỏ qua email này.`,
  });
}

/**
 * Tài khoản người dùng app: đăng nhập qua Firebase hoặc bằng mã gửi qua email. API không giữ mật khẩu.
 * App desktop dùng device flow (RFC 8628) rồi gửi token trong header Authorization.
 */
export function createAuth(env: Env) {
  const sandbox = env.ENVIRONMENT === "development" && !env.FIREBASE_PROJECT_ID;
  return betterAuth({
    baseURL: env.API_ORIGIN,
    basePath: "/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.SITE_ORIGIN],
    database: drizzleAdapter(createDb(env.DB), { provider: "sqlite", schema }),
    // Mỗi Worker isolate có bộ nhớ riêng, nên bộ đếm phải nằm trong database.
    rateLimit: { enabled: env.ENVIRONMENT !== "test", storage: "database" },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // Cookie localhost dùng chung giữa các cổng. Giữ nguyên phiên của pnpm dev.
      ...(sandbox && { cookiePrefix: "emotion-polar-sandbox" }),
    },
    telemetry: { enabled: false },
    plugins: [
      emailOTP({
        expiresIn: OTP_MINUTES * 60,
        storeOTP: "hashed",
        ...(env.ENVIRONMENT === "development" && { generateOTP: () => DEVELOPMENT_OTP }),
        sendVerificationOTP: ({ email, otp }) => sendOtp(env, email, otp),
      }),
      deviceAuthorization({
        verificationUri: `${env.SITE_ORIGIN}/device`,
        validateClient: (clientId) => DEVICE_CLIENTS.has(clientId),
      }),
      ...(!sandbox ? [firebaseSignIn(env.FIREBASE_PROJECT_ID)] : []),
      bearer(),
    ],
  });
}

export async function requireUser(env: Env, headers: Headers): Promise<User> {
  const session = await createAuth(env).api.getSession({ headers });
  if (!session) throw new AppError("unauthorized", "Cần đăng nhập");
  const { id, email, name, createdAt } = session.user;
  return { id, email, name, createdAt: createdAt.toISOString() };
}
