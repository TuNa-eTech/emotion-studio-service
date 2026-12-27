import { createRemoteJWKSet, jwtVerify } from "jose";
import { AppError } from "../lib/errors.ts";

export const repository = "TuNa-eTech/emotion-studio";
const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL("/.well-known/jwks", issuer));

/** Không nhận khóa dùng chung với CMS. GitHub cấp JWT ngắn hạn riêng cho từng job. */
export async function verifyReleaseWorkflow(authorization: string | undefined, tag: string) {
  const match = /^Bearer (\S+)$/i.exec(authorization ?? "");
  if (!match?.[1]) throw new AppError("unauthorized", "Thiếu token GitHub Actions");
  let claims;
  try {
    ({ payload: claims } = await jwtVerify(match[1], keys, {
      algorithms: ["RS256"],
      issuer,
      audience: "https://api.emotionstudio.dev/releases",
      requiredClaims: ["exp", "iat"],
      maxTokenAge: "10m",
    }));
  } catch {
    throw new AppError("unauthorized", "Token GitHub Actions không hợp lệ hoặc đã hết hạn");
  }
  const ref = "refs/tags/" + tag;
  const workflow = repository + "/.github/workflows/release.yml@" + ref;
  if (
    claims.repository_id !== "1499345839" ||
    claims.repository_owner_id !== "70469740" ||
    claims.repository !== repository ||
    claims.ref_type !== "tag" ||
    claims.ref !== ref ||
    (claims.event_name !== "push" && claims.event_name !== "workflow_dispatch") ||
    claims.workflow_ref !== workflow ||
    (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow)
  ) {
    throw new AppError("forbidden", "Chỉ workflow phát hành của Emotion Studio được công bố tag này");
  }
}
