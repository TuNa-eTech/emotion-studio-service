import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        d1Databases: ["LEGACY_DB"],
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(`${import.meta.dirname}/migrations`),
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else",
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
