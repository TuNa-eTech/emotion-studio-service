import type { BillingEnvironment } from "@app-hub/contracts";
import { createPolar } from "@polar-sh/sdk/2026-10";

/*
 * Nơi duy nhất biết token và địa chỉ của Polar. Dùng SDK 1.0.x vì từ 1.1 trở đi cần Node 24,
 * còn repo này đang ở Node 22. Phiên bản API ghim ở đường dẫn import, và phải trùng với phiên bản
 * đã chọn ở webhook endpoint.
 */
type PolarEnv = Env & { POLAR_ACCESS_TOKEN?: string; POLAR_WEBHOOK_SECRET?: string };

export interface PolarConfig {
  provider: "polar";
  environment: BillingEnvironment;
  organizationId: string;
  accessToken: string | null;
  webhookSecret: string | null;
}

/**
 * Cấu hình Polar, hoặc null khi môi trường này không bật Polar.
 * Đơn thử không bao giờ được cấp quyền trên production, và máy local không bao giờ được chạm tới tiền thật.
 */
export function polarConfig(env: Env): PolarConfig | null {
  const { POLAR_ENVIRONMENT: environment, POLAR_ORGANIZATION_ID: organizationId } = env;
  if (env.POLAR_ENABLED !== "1" || !organizationId) return null;
  if ((env.ENVIRONMENT === "production") !== (environment === "production")) {
    throw new Error(`Polar ${environment} không được dùng ở môi trường ${env.ENVIRONMENT}`);
  }
  const { POLAR_ACCESS_TOKEN, POLAR_WEBHOOK_SECRET } = env as PolarEnv;
  return {
    provider: "polar",
    environment,
    organizationId,
    accessToken: POLAR_ACCESS_TOKEN || null,
    webhookSecret: POLAR_WEBHOOK_SECRET || null,
  };
}

export type PolarClient = ReturnType<typeof createPolar>;

export function polarClient(config: PolarConfig | null): PolarClient | null {
  if (!config?.accessToken) return null;
  return createPolar({ accessToken: config.accessToken, environment: config.environment, timeout: 8 });
}

/** Địa chỉ trả cho khách phải thuộc đúng hệ thống Polar đang dùng. */
export function assertPolarUrl(url: string, environment: BillingEnvironment): string {
  const { protocol, hostname, username, password, port } = new URL(url);
  const sandbox = hostname === "sandbox.polar.sh" || hostname.endsWith(".sandbox.polar.sh");
  const polar = hostname === "polar.sh" || hostname.endsWith(".polar.sh");
  if (!polar || protocol !== "https:" || port || username || password || sandbox !== (environment === "sandbox")) {
    throw new Error(`Polar trả về địa chỉ không thuộc ${environment}`);
  }
  return url;
}
