import { bindings, defineConfig } from "cf/config";
import { apiWorkerName, customDomains, environmentFor } from "../../config/environments.ts";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  return {
    worker: {
      name: `app-hub-cms${environment.suffix}`,
      entrypoint,
      compatibilityDate: "2026-12-17",
      domains: customDomains(environment.cmsOrigin),
      workersDev: false,
      observability: { enabled: true, traces: { enabled: true } },
      assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*"] },
      env: { API: bindings.worker({ worker: apiWorkerName(environment), exportName: "Admin" }) },
    },
  };
});
