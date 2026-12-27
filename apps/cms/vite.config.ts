import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { devPorts, devStateDir, isolateLocalRegistry, sandboxVite } from "../../config/dev.ts";

isolateLocalRegistry();

export default defineConfig({
  ...sandboxVite,
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    cloudflare({
      persistState: devStateDir ? { path: `${devStateDir}/cms` } : true,
      inspectorPort: devPorts.cmsInspector,
    }),
  ],
  resolve: { alias: { "@": `${import.meta.dirname}/src` } },
  server: { port: devPorts.cms, strictPort: true },
});
