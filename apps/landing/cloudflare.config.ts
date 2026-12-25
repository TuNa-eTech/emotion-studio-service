import { defineConfig } from "cf/config";
import { customDomains, environmentFor } from "../../config/environments.ts";

/** Chỉ có file tĩnh, không có mã Worker: `cf deploy ./dist` tải thư mục Astro đã build lên. */
export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  return {
    worker: {
      name: `app-hub-landing${environment.suffix}`,
      compatibilityDate: "2026-12-17",
      domains: customDomains(environment.siteOrigin),
      workersDev: false,
      assets: { notFoundHandling: "404-page" },
    },
  };
});
