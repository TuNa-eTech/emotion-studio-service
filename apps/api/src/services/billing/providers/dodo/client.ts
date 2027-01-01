import type { BillingEnvironment } from "@app-hub/contracts";
import DodoPayments from "dodopayments";

export type DodoClient = DodoPayments;

const MODE = { sandbox: "test", production: "live" } as const;
/** Khóa thử và khóa thật có tiền tố khác nhau. Nhầm môi trường thì từ chối ngay, trước khi gọi ra ngoài. */
export const keyMatches = (apiKey: string, environment: BillingEnvironment) => apiKey.startsWith(`dodo_${MODE[environment]}_`);

export const dodoClient = (apiKey: string, environment: BillingEnvironment): DodoClient =>
  new DodoPayments({
    bearerToken: apiKey,
    webhookKey: null,
    environment: `${MODE[environment]}_mode`,
    timeout: 8_000,
    maxRetries: 1,
    // Nhật ký của SDK có thể chép nội dung trả về.
    logLevel: "off",
  });

/** Mã tài khoản bán hàng của khóa này. Mọi tài khoản đều có ít nhất một thương hiệu. */
export async function accountOf(client: DodoClient): Promise<string> {
  const { items } = await client.brands.list();
  const accountId = items[0]?.business_id;
  if (!accountId) throw new Error("dodo account has no brand");
  return accountId;
}

/** Những sự kiện làm đổi tiền hoặc quyền. Loại khác không cần nhận. */
export const WEBHOOK_TYPES = [
  "payment.succeeded",
  "refund.succeeded",
  "refund.failed",
  "dispute.opened",
  "dispute.expired",
  "dispute.accepted",
  "dispute.cancelled",
  "dispute.challenged",
  "dispute.won",
  "dispute.lost",
  "subscription.active",
  "subscription.renewed",
  "subscription.updated",
  "subscription.on_hold",
  "subscription.past_due",
  "subscription.paused",
  "subscription.unpaused",
  "subscription.cancelled",
  "subscription.failed",
  "subscription.expired",
] as const;

async function findWebhook(client: DodoClient, url: string): Promise<DodoPayments.WebhookDetails | null> {
  for await (const webhook of client.webhooks.list()) if (webhook.url === url) return webhook;
  return null;
}

/** Có sẵn webhook cho đúng địa chỉ này thì dùng lại, không tạo thêm. */
export async function ensureWebhook(client: DodoClient, url: string): Promise<{ id: string; secret: string }> {
  const found = await findWebhook(client, url);
  const settings = { url, filter_types: [...WEBHOOK_TYPES], disabled: false };
  const { id } = found
    ? await client.webhooks.update(found.id, settings)
    : await client.webhooks.create({ ...settings, description: "Emotion Studio billing" });
  return { id, secret: (await client.webhooks.retrieveSecret(id)).secret };
}

export async function webhookProblems(client: DodoClient, url: string): Promise<string[]> {
  const webhook = await findWebhook(client, url);
  if (!webhook) return ["Dodo Payments chưa có webhook trỏ về địa chỉ này"];
  const problems: string[] = [];
  if (webhook.disabled) problems.push("Webhook đang tắt trên Dodo Payments");
  // Không lọc loại nào nghĩa là nhận tất cả.
  const types = webhook.filter_types ?? [];
  const lacking = types.length ? WEBHOOK_TYPES.filter((type) => !types.includes(type)) : [];
  if (lacking.length) problems.push(`Webhook chưa nhận: ${lacking.join(", ")}`);
  return problems;
}
