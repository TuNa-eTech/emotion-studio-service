import { defineConfig } from "astro/config";
import { environmentFor } from "../../config/environments.ts";

const modeFlag = process.argv.indexOf("--mode");
const mode = modeFlag > 0 ? process.argv[modeFlag + 1] : process.argv.includes("dev") ? "development" : "production";

export default defineConfig({
  site: environmentFor(mode).siteOrigin,
  server: { port: 4321 },
});
