import { agentRoutes } from "./agent.ts";
import { cors } from "hono/cors";
import { createAuth } from "../../auth/user.ts";
import { createRootRouter } from "../../lib/http.ts";
import { serveFile } from "../../services/files.ts";
import { accountRoutes } from "./account.ts";
import { aiRoutes } from "./ai.ts";
import { billingRoutes } from "./billing.ts";
import { contentRoutes } from "./content.ts";
import { githubReleaseRoutes } from "./github-release.ts";
import { billingWebhookRoutes } from "./billing-webhook.ts";
import { mediaRoutes } from "./media.ts";

/** API công khai: api.<tên miền>. */
export function createPublicApp() {
  const app = createRootRouter();

  app.get("/health", (c) => c.json({ ok: true }));

  // Các máy chủ gọi vào, không phải trình duyệt, nên không cần CORS.
  app.route("/v1", billingWebhookRoutes);
  app.route("/v1", githubReleaseRoutes);

  // Trang /device của landing gọi sang bằng cookie, nên chỉ mở cho đúng nguồn đó.
  app.use(cors({ origin: (_origin, c) => c.env.SITE_ORIGIN, credentials: true }));

  app.on(["GET", "POST"], "/auth/*", (c) => createAuth(c.env).handler(c.req.raw));
  app.get("/files/:id/:filename", (c) => serveFile(c.env, c.var.db, c.req.param("id"), c.req.raw));

  app.route("/v1", accountRoutes);
  app.route("/v1", aiRoutes);
  app.route("/v1", agentRoutes);
  app.route("/v1", billingRoutes);
  app.route("/v1", mediaRoutes);
  app.route("/v1", contentRoutes);

  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", { type: "http", scheme: "bearer" });
  app.doc31("/openapi.json", (c) => ({
    openapi: "3.1.0",
    info: { title: "App Hub API", version: "1" },
    servers: [{ url: c.env.API_ORIGIN }],
  }));
  return app;
}
