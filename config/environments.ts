/**
 * Nơi duy nhất khai báo tên miền và tài nguyên của từng môi trường.
 * Ba app đều đọc từ đây. Chọn môi trường bằng `--mode` (staging, production).
 */
export type EnvironmentName = "development" | "test" | "staging" | "production";

export interface Environment {
  name: EnvironmentName;
  /** Gắn vào tên Worker, D1 và R2 để các môi trường không dùng chung dữ liệu. */
  suffix: "" | "-staging";
  siteOrigin: string;
  apiOrigin: string;
  cmsOrigin: string;
  /** Địa chỉ gửi mã đăng nhập. Tên miền phải được bật Email Sending trên Cloudflare. */
  emailFrom: string;
  /**
   * Ứng dụng Cloudflare Access đứng trước CMS. Bỏ trống thì API quản trị từ chối mọi yêu cầu.
   * Đây không phải bí mật: `teamDomain` dạng https://<team>.cloudflareaccess.com.
   */
  access: { teamDomain: string; aud: string };
}

const local = {
  suffix: "",
  siteOrigin: "http://localhost:4321",
  apiOrigin: "http://localhost:8787",
  cmsOrigin: "http://localhost:5173",
  emailFrom: "login@example.com",
  access: { teamDomain: "", aud: "" },
} as const;

// TODO: thay example.com bằng tên miền thật và điền `access` trước lần deploy đầu tiên.
const environments: Record<EnvironmentName, Environment> = {
  development: { name: "development", ...local },
  test: { name: "test", ...local },
  staging: {
    name: "staging",
    suffix: "-staging",
    siteOrigin: "https://staging.example.com",
    apiOrigin: "https://api-staging.example.com",
    cmsOrigin: "https://cms-staging.example.com",
    emailFrom: "login@example.com",
    access: { teamDomain: "", aud: "" },
  },
  production: {
    name: "production",
    suffix: "",
    siteOrigin: "https://example.com",
    apiOrigin: "https://api.example.com",
    cmsOrigin: "https://cms.example.com",
    emailFrom: "login@example.com",
    access: { teamDomain: "", aud: "" },
  },
};

/** Lệnh API của `cf` không truyền mode; khi đó coi là production, giống `cf build`. */
export function environmentFor(mode: string | undefined): Environment {
  const environment = environments[(mode ?? "production") as EnvironmentName];
  if (!environment) throw new Error(`Không có môi trường "${mode}" trong config/environments.ts`);
  return environment;
}

/** Tên Worker API. CMS liên kết tới Worker này theo tên, nên hai bên phải lấy từ cùng một chỗ. */
export const apiWorkerName = (environment: Environment) => `app-hub-api${environment.suffix}`;

/** Tên database D1. Lần deploy và lệnh migrate đều tìm database theo tên này. */
export const databaseName = (environment: Environment) => `app-hub${environment.suffix}`;

/** Hàng đợi của các job AI. Worker API vừa gửi vừa nhận. */
export const aiJobsQueueName = (environment: Environment) => `app-hub-ai-jobs${environment.suffix}`;

/** ID giả cho D1 ở máy local, để `cf d1 ... --local` mở đúng database mà dev server đang dùng. */
export const LOCAL_DATABASE_ID = "00000000-0000-4000-8000-000000000001";

/** Tên miền tùy chỉnh cho Worker; ở máy local thì không có. */
export function customDomains(origin: string): string[] {
  const { protocol, hostname } = new URL(origin);
  return protocol === "https:" ? [hostname] : [];
}
