import { devPorts } from "./dev.ts";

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
  /**
   * Ứng dụng web trong Firebase (Project settings > Your apps). Bỏ trống thì trang /device chỉ còn
   * mã qua email. Đây không phải bí mật: trình duyệt nào mở trang đăng nhập cũng nhận được.
   */
  firebase: FirebaseConfig;
  /** Chỉ yêu cầu bộ khóa AI khi chủ động cấu hình ở môi trường đó. */
  studioSecretsEnabled: boolean;
  polar: PolarConfig;
}

export interface PolarConfig {
  /** Sandbox và production của Polar là hai hệ thống riêng: khác tổ chức, token và dữ liệu. */
  environment: "sandbox" | "production";
  /** ID tổ chức, không phải bí mật. Sự kiện của tổ chức khác không bao giờ cấp quyền. */
  organizationId: string;
  /**
   * Bật thì Worker bắt buộc có POLAR_ACCESS_TOKEN và POLAR_WEBHOOK_SECRET lúc deploy.
   * Đây chỉ là khóa ngoài: vẫn phải công bố giá và mở bán trong CMS thì khách mới mua được.
   */
  enabled: boolean;
}

export interface FirebaseConfig {
  projectId: string;
  apiKey: string;
  authDomain: string;
}

/** Mọi môi trường dùng chung một project Firebase; tài khoản và license vẫn nằm riêng ở D1 của từng nơi. */
const firebase: FirebaseConfig = {
  projectId: "emotion-studio-a2d26",
  apiKey: "AIzaSyBKxwXHOFNwmPsiplvlKOPaU5K_esShbnE",
  authDomain: "emotion-studio-a2d26.firebaseapp.com",
};

const polarSandbox: PolarConfig = {
  environment: "sandbox",
  organizationId: "d1121e64-f215-4cc4-a977-d3cebdd592d6",
  enabled: false,
};

const local = {
  suffix: "" as const,
  siteOrigin: `http://localhost:${devPorts.landing}`,
  apiOrigin: `http://localhost:${devPorts.api}`,
  cmsOrigin: `http://localhost:${devPorts.cms}`,
  emailFrom: "login@emotionstudio.dev",
  access: { teamDomain: "", aud: "" },
  // Dùng mã đăng nhập local trong cửa sổ thử thanh toán, tránh đăng nhập Firebase thật.
  firebase: process.env["EMOTION_STUDIO_POLAR_SANDBOX"] === "1" ? { projectId: "", apiKey: "", authDomain: "" } : firebase,
  studioSecretsEnabled: true,
  polar: { ...polarSandbox, enabled: true },
} satisfies Partial<Environment>;

// TODO: điền `access` của từng môi trường trước khi mở CMS. Còn trống thì CMS bị từ chối.
const environments: Record<EnvironmentName, Environment> = {
  development: { name: "development", ...local },
  // Test ký token bằng khóa riêng, không gọi tới Firebase.
  test: { name: "test", ...local, firebase: { ...firebase, projectId: "firebase-test" } },
  staging: {
    name: "staging",
    suffix: "-staging",
    siteOrigin: "https://staging.emotionstudio.dev",
    apiOrigin: "https://api-staging.emotionstudio.dev",
    cmsOrigin: "https://cms-staging.emotionstudio.dev",
    emailFrom: "login@emotionstudio.dev",
    access: { teamDomain: "", aud: "" },
    firebase,
    studioSecretsEnabled: false,
    polar: polarSandbox,
  },
  production: {
    name: "production",
    suffix: "",
    siteOrigin: "https://emotionstudio.dev",
    apiOrigin: "https://api.emotionstudio.dev",
    cmsOrigin: "https://cms.emotionstudio.dev",
    emailFrom: "login@emotionstudio.dev",
    access: {
      teamDomain: "https://rapid-heart-b2c8.cloudflareaccess.com",
      aud: "bcf02f47ac1b913063affcb5fa5b17908908a70af2917caa60304f824d73b6a3",
    },
    firebase,
    // Cấp quyền quản trị và mã hóa kết nối. Từng model vẫn cần được duyệt trong CMS trước khi chạy.
    studioSecretsEnabled: true,
    // Deploy cần đủ POLAR_ACCESS_TOKEN và POLAR_WEBHOOK_SECRET. Chỉ mở bán trong CMS sau khi Polar duyệt tài khoản.
    polar: { environment: "production", organizationId: "9e2340ca-e04c-4d24-a643-b56d70d8e0e7", enabled: true },
  },
};

/** Lệnh API của `cf` không truyền mode; khi đó coi là production, giống `cf build`. */
export function environmentFor(mode: string | undefined): Environment {
  const environment = environments[(mode ?? "production") as EnvironmentName];
  if (!environment) throw new Error(`Không có môi trường "${mode}" trong config/environments.ts`);
  // Tiền thật chỉ được đi qua production, và production không được nhận đơn thử.
  if ((environment.name === "production") !== (environment.polar.environment === "production")) {
    throw new Error(`Môi trường "${environment.name}" đang trỏ nhầm sang Polar ${environment.polar.environment}`);
  }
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
