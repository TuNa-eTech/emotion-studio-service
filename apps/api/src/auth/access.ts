import type { AdminIdentity } from "@app-hub/contracts";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import { AppError } from "../lib/errors.ts";

export type AuthenticateAdmin = (request: Request, env: Env) => Promise<AdminIdentity>;

const keySets = new Map<string, JWTVerifyGetKey>();

function accessKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", teamDomain));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

export async function verifyAccessToken(
  token: string,
  options: { teamDomain: string; aud: string; keys: JWTVerifyGetKey },
): Promise<AdminIdentity> {
  try {
    const { payload } = await jwtVerify(token, options.keys, {
      issuer: options.teamDomain,
      audience: options.aud,
      algorithms: ["RS256"],
    });
    if (typeof payload.email === "string") return { email: payload.email };
  } catch (error) {
    console.warn({ message: "access token rejected", error: error instanceof Error ? error.message : String(error) });
  }
  throw new AppError("unauthorized", "Phiên đăng nhập CMS không hợp lệ hoặc đã hết hạn");
}

/**
 * Xác thực nhân sự CMS bằng JWT của Cloudflare Access.
 * Không dùng `ctx.access`: nó không đi qua service binding và cũng không có ở Worker chứa static assets.
 */
export const authenticateWithAccess: AuthenticateAdmin = async (request, env) => {
  if (env.ENVIRONMENT === "development") return { email: "dev@localhost.test" };

  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: aud } = env;
  if (!teamDomain || !aud) {
    throw new AppError("forbidden", "Chưa cấu hình Cloudflare Access trong config/environments.ts");
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) throw new AppError("unauthorized", "Cần đăng nhập CMS qua Cloudflare Access");
  return verifyAccessToken(token, { teamDomain, aud, keys: accessKeys(teamDomain) });
};
