import { GitHubRelease, Release } from "@app-hub/contracts";
import { createRoute } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { verifyReleaseWorkflow } from "../../auth/github.ts";
import { AppError } from "../../lib/errors.ts";
import { createRouter, errorResponses, jsonBody, jsonResponse } from "../../lib/http.ts";
import { publishGitHubRelease } from "../../services/github-release.ts";

export const githubReleaseRoutes = createRouter();
const path = "/apps/emotion-studio/github-release";

githubReleaseRoutes.use(
  path,
  bodyLimit({
    maxSize: 256 * 1024,
    onError: () => {
      throw new AppError("bad_request", "Nội dung quá lớn");
    },
  }),
);
githubReleaseRoutes.openapi(
  createRoute({
    method: "post",
    path,
    tags: ["Phát hành"],
    summary: "Công bố bản ổn định từ GitHub Actions",
    security: [{ bearer: [] }],
    request: { body: jsonBody(GitHubRelease) },
    responses: { 200: jsonResponse(Release, "Bản phát hành"), ...errorResponses },
  }),
  async (c) => {
    const manifest = c.req.valid("json");
    const source = await verifyReleaseWorkflow(c.req.header("Authorization"), manifest);
    return c.json(await publishGitHubRelease(c.env, c.var.db, manifest, source), 200);
  },
);
