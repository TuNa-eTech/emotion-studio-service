import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        d1Databases: ["LEGACY_DB"],
        bindings: {
          AI_ADMIN_GRANTS: "",
          AI_MASTER_KEY: "",
          TEST_MIGRATIONS: await readD1Migrations(`${import.meta.dirname}/migrations`),
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
          POLAR_ACCESS_TOKEN: "polar_oat_test_only",
          POLAR_WEBHOOK_SECRET: "whsec_dGVzdC1vbmx5LXBvbGFyLXdlYmhvb2stc2VjcmV0",
        },
      },
    })),
  ],
  test: { globalSetup: ["./test/agent-server.ts"], setupFiles: ["./test/setup.ts"] },
});
