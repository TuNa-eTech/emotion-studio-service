import { defineConfig } from "astro/config";
import { devPorts, sandboxVite } from "../../config/dev.ts";
import { environmentFor } from "../../config/environments.ts";

const modeFlag = process.argv.indexOf("--mode");
const mode = modeFlag > 0 ? process.argv[modeFlag + 1] : process.argv.includes("dev") ? "development" : "production";
const { siteOrigin, apiOrigin, firebase } = environmentFor(mode);

export default defineConfig({
  site: siteOrigin,
  server: { port: devPorts.landing },
  // Tính địa chỉ trước khi đóng gói vì lúc render HTML, import.meta.dirname đã đổi.
  vite: {
    ...sandboxVite,
    define: { __APP_HUB_API_ORIGIN__: JSON.stringify(apiOrigin), __APP_HUB_FIREBASE__: JSON.stringify(firebase) },
  },
});
