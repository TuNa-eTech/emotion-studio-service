import type { BillingEnvironment } from "@app-hub/contracts";
import { PolarClientError, PolarError } from "@polar-sh/sdk";
import { createPolar } from "@polar-sh/sdk/2026-10";

/*
 * Nơi duy nhất biết token và địa chỉ của Polar. Dùng SDK 1.0.x vì từ 1.1 trở đi cần Node 24,
 * còn repo này đang ở Node 22. Phiên bản API ghim ở đường dẫn import, và phải trùng với phiên bản
 * đã chọn ở webhook endpoint.
 */
type PolarEnv = Env & { POLAR_ACCESS_TOKEN?: string; POLAR_WEBHOOK_SECRET?: string };

export interface PolarConfig {
  environment: BillingEnvironment;
  organizationId: string;
  accessToken: string | null;
  webhookSecret: string | null;
}

export interface Scope {
  environment: BillingEnvironment;
  organizationId: string;
}

/**
 * Cấu hình Polar, hoặc null khi môi trường này không bật thanh toán.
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

/** SDK chép nguyên phản hồi của Polar vào thông báo lỗi, có thể kèm email của khách. Chỉ ghi loại lỗi và mã HTTP. */
export function describePolarError(error: unknown): string {
  if (error instanceof PolarClientError) return `Polar HTTP ${error.statusCode}`;
  if (error instanceof PolarError) return "Lỗi kết nối Polar";
  // Cả lỗi mạng, tham số của Drizzle và lỗi gốc đều có thể chứa dữ liệu riêng.
  return "Không thể xử lý giao dịch";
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

/** Đưa mốc thời gian của Polar về đủ 6 chữ số lẻ, để so sánh bằng thứ tự chữ mà không mất micro giây. */
export function stamp(value: { created_at: string; modified_at: string | null }): string {
  const raw = value.modified_at ?? value.created_at;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(?:Z|\+00:00)$/.exec(raw);
  if (!match) return `${new Date(raw).toISOString().slice(0, -1)}000Z`;
  return `${match[1]}.${(match[2] ?? "").padEnd(6, "0").slice(0, 6)}Z`;
}

export const orderKey = ({ environment, organizationId }: Scope, polarOrderId: string) =>
  `polar:${environment}:${organizationId}:order:${polarOrderId}`;
/** Ngược lại với `orderKey`. Trả về null khi lô không đến từ một đơn Polar. */
export function parseOrderKey(key: string): (Scope & { polarOrderId: string }) | null {
  const [, environment, organizationId, polarOrderId] = /^polar:(sandbox|production):([^:]+):order:([^:]+)$/.exec(key) ?? [];
  if (!environment || !organizationId || !polarOrderId) return null;
  return { environment: environment as Scope["environment"], organizationId, polarOrderId };
}
export const subscriptionKey = ({ environment, organizationId }: Scope, polarSubscriptionId: string) =>
  `polar:${environment}:${organizationId}:sub:${polarSubscriptionId}`;
