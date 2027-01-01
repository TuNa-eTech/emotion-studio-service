import type { Scope } from "./types.ts";

/** Đưa mốc thời gian về đủ 6 chữ số lẻ, để so sánh bằng thứ tự chữ mà không mất micro giây. */
export function stamp(value: { created_at: string; modified_at: string | null }): string {
  const raw = value.modified_at ?? value.created_at;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(?:Z|\+00:00)$/.exec(raw);
  if (!match) return `${new Date(raw).toISOString().slice(0, -1)}000Z`;
  return `${match[1]}.${(match[2] ?? "").padEnd(6, "0").slice(0, 6)}Z`;
}

/** Mã lô credit của một đơn. Có tên cổng ở đầu, nên đơn của hai cổng không bao giờ trùng lô. */
export const orderKey = ({ provider, environment, organizationId }: Scope, polarOrderId: string) =>
  `${provider}:${environment}:${organizationId}:order:${polarOrderId}`;
/** Ngược lại với `orderKey`. Trả về null khi lô không đến từ một đơn đã mua. */
export function parseOrderKey(key: string): (Scope & { polarOrderId: string }) | null {
  const [, provider, environment, organizationId, polarOrderId] =
    /^(polar|dodo):(sandbox|production):([^:]+):order:([^:]+)$/.exec(key) ?? [];
  if (!provider || !environment || !organizationId || !polarOrderId) return null;
  return {
    provider: provider as Scope["provider"],
    environment: environment as Scope["environment"],
    organizationId,
    polarOrderId,
  };
}
export const subscriptionKey = ({ provider, environment, organizationId }: Scope, polarSubscriptionId: string) =>
  `${provider}:${environment}:${organizationId}:sub:${polarSubscriptionId}`;
