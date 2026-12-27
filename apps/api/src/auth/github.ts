import type { GitHubRelease } from "@app-hub/contracts";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { AppError } from "../lib/errors.ts";

export const repository = "TuNa-eTech/emotion-studio";
const issuer = "https://token.actions.githubusercontent.com";
const keys = createRemoteJWKSet(new URL("/.well-known/jwks", issuer));
export type ReleaseSource = "tag" | "intel-supplement";

/** Không nhận khóa dùng chung với CMS. GitHub cấp JWT ngắn hạn riêng cho từng job. */
export async function verifyReleaseWorkflow(
  authorization: string | undefined,
  manifest: GitHubRelease,
): Promise<ReleaseSource> {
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
  // Workflow của tag cũ chỉ hỗ trợ ba nền tảng. Nhánh main chỉ được bổ sung đúng file còn thiếu.
  const supplement =
    claims.ref_type === "branch" &&
    claims.event_name === "workflow_dispatch" &&
    manifest.tag === "v0.1.0" &&
    manifest.assets.length === 1 &&
    manifest.assets[0]?.platform === "macos-x64" &&
    manifest.assets[0].filename === "Emotion-Studio-0.1.0-macos-x64.dmg";
  const ref = supplement ? "refs/heads/main" : "refs/tags/" + manifest.tag;
  const workflow = repository + "/.github/workflows/release.yml@" + ref;
  if (
    claims.repository_id !== "1499345839" ||
    claims.repository_owner_id !== "70469740" ||
    claims.repository !== repository ||
    claims.ref_type !== (supplement ? "branch" : "tag") ||
    claims.ref !== ref ||
    (claims.event_name !== "push" && claims.event_name !== "workflow_dispatch") ||
    claims.workflow_ref !== workflow ||
    (claims.job_workflow_ref !== undefined && claims.job_workflow_ref !== workflow)
  ) {
    throw new AppError("forbidden", "Chỉ workflow phát hành của Emotion Studio được công bố tag này");
  }
  return supplement ? "intel-supplement" : "tag";
}
