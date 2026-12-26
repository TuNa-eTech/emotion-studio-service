import { bindings, defineConfig, exports, triggers } from "cf/config";
import {
  aiJobsQueueName,
  apiWorkerName,
  customDomains,
  databaseName,
  environmentFor,
  LOCAL_DATABASE_ID,
} from "../../config/environments.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import type { AiJobMessage } from "./src/services/ai-jobs.ts";

export default defineConfig(({ mode }) => {
  const environment = environmentFor(mode);
  const deployed = environment.name === "staging" || environment.name === "production";
  return {
    worker: {
      name: apiWorkerName(environment),
      entrypoint,
      compatibilityDate: "2026-12-17",
      compatibilityFlags: ["nodejs_compat"],
      domains: customDomains(environment.apiOrigin),
      // Chỉ chạy trên tên miền chính thức, không mở thêm cửa ở workers.dev.
      workersDev: false,
      observability: { enabled: true, traces: { enabled: true } },
      exports: {
        // API quản trị. Không có địa chỉ công khai: chỉ CMS gọi được, qua service binding.
        Admin: exports.worker(),
      },
      triggers: [
        // Mỗi lần một job, vì một lần gọi nhà cung cấp có thể mất vài phút.
        triggers.queue({ name: aiJobsQueueName(environment), maxBatchSize: 1, maxRetries: 3 }),
        triggers.scheduled({ schedule: "*/10 * * * *" }),
      ],
      env: {
        DB: bindings.d1({
          name: databaseName(environment),
          ...(deployed ? {} : { id: LOCAL_DATABASE_ID }),
        }),
        FILES: bindings.r2({ name: `app-hub-files${environment.suffix}` }),
        AI_JOBS: bindings.queue<AiJobMessage>({ name: aiJobsQueueName(environment) }),
        EMAIL: bindings.sendEmail({ allowedSenderAddresses: [environment.emailFrom] }),
        EMAIL_FROM: bindings.text<string>(environment.emailFrom),
        ENVIRONMENT: bindings.text<typeof environment.name>(environment.name),
        API_ORIGIN: bindings.text<string>(environment.apiOrigin),
        SITE_ORIGIN: bindings.text<string>(environment.siteOrigin),
        ACCESS_TEAM_DOMAIN: bindings.text<string>(environment.access.teamDomain),
        ACCESS_AUD: bindings.text<string>(environment.access.aud),
        FIREBASE_PROJECT_ID: bindings.text<string>(environment.firebase.projectId),
        BETTER_AUTH_SECRET: bindings.secret(),
        ...((environment.studioSecretsEnabled || environment.polar.enabled) && {
          AI_ADMIN_GRANTS: bindings.secret(),
        }),
        ...(environment.studioSecretsEnabled && {
          AI_MASTER_KEY: bindings.secret(),
          AI_ALLOWED_MODELS: bindings.secret(),
        }),
        POLAR_ENVIRONMENT: bindings.text<"sandbox" | "production">(environment.polar.environment),
        POLAR_ORGANIZATION_ID: bindings.text<string>(environment.polar.organizationId),
        POLAR_ENABLED: bindings.text<"0" | "1">(environment.polar.enabled ? "1" : "0"),
        // `bindings.secret()` bắt buộc phải có lúc deploy, nên chỉ khai báo ở nơi đã bật thanh toán.
        ...(environment.polar.enabled && {
          POLAR_ACCESS_TOKEN: bindings.secret(),
          POLAR_WEBHOOK_SECRET: bindings.secret(),
        }),
      },
    },
  };
});
