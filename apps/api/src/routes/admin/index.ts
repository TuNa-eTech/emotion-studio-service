import { manualSalesRoutes } from "./manual-sales.ts";
import { reportRoutes } from "./reports.ts";
import type { AuthenticateAdmin } from "../../auth/access.ts";
import { createRootRouter } from "../../lib/http.ts";
import { accountRoutes } from "./accounts.ts";
import { manualGrantRoutes } from "./manual-grants.ts";
import { studioRoutes } from "./studio.ts";
import { aiRoutes } from "./ai.ts";
import { appRoutes } from "./apps.ts";
import { billingRoutes } from "./billing.ts";
import { fileRoutes } from "./files.ts";
import { mediaRoutes } from "./media.ts";
import { postRoutes } from "./posts.ts";
import { releaseRoutes } from "./releases.ts";
import { templateRoutes } from "./templates.ts";

/** API quản trị. Mọi route đều qua `authenticate`; đường dẫn khớp với phía CMS nên giữ tiền tố /api. */
export function createAdminApp(authenticate: AuthenticateAdmin) {
  const app = createRootRouter();
  app.use(async (c, next) => {
    c.set("admin", await authenticate(c.req.raw, c.env));
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  });
  for (const routes of [
    accountRoutes,
    manualGrantRoutes,
    appRoutes,
    fileRoutes,
    releaseRoutes,
    templateRoutes,
    postRoutes,
    aiRoutes,
    studioRoutes,
    reportRoutes,
    manualSalesRoutes,
    billingRoutes,
    mediaRoutes,
  ]) {
    app.route("/api", routes);
  }
  return app;
}
