import { BillingPlans, billingProviderNames } from "@app-hub/contracts";
import { apiOrigin, APP_SLUG } from "./hub.ts";

/** Chỉ dùng khi build không có API (LANDING_OFFLINE=1). Bản thật luôn lấy giá từ API. */
export const offlinePlans: BillingPlans = {
  onSale: false,
  pastProviders: [],
  provider: "polar",
  providerName: billingProviderNames.polar,
  currency: "usd",
  proPriceCents: 999,
  proCredits: 2_800_000,
  creditsPerUsd: 200_000,
  minTopUpUsd: 5,
  maxTopUpUsd: 1_000,
};

export const formatNumber = (value: number) => value.toLocaleString("en-US");
export const usd = (value: number) => `$${formatNumber(value)}`;
export const price = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Các mức nạp làm ví dụ, luôn nằm trong khoảng đang bán. */
const examples = ({ minTopUpUsd: min, maxTopUpUsd: max }: BillingPlans) =>
  [...new Set([min, 20, 100, max])].filter((amount) => amount >= min && amount <= max).sort((a, b) => a - b);
export const topUpRows = (plans: BillingPlans) =>
  examples(plans).map((amount) => [usd(amount), formatNumber(amount * plans.creditsPerUsd)] as const);

/** Mọi câu trên trang giá phụ thuộc vào bản giá. Lúc build và lúc mở trang dùng chung, nên không thể lệch chữ. */
export const planTexts = (plans: BillingPlans) => ({
  "pro-price": price(plans.proPriceCents),
  "pro-credits": `${formatNumber(plans.proCredits)} Emotion credits each month`,
  "top-up": `With an active Pro plan, you can add ${usd(plans.minTopUpUsd)} to ${usd(plans.maxTopUpUsd)} at a time, in whole dollars. Each dollar buys ${formatNumber(plans.creditsPerUsd)} credits. Tax is extra.`,
  seller: `${plans.providerName} is the merchant of record. It takes the payment, handles tax and sends your receipt.`,
});

/** Giá mới nhất từ API. Lỗi mạng thì trang giữ nguyên bản lúc build. */
export async function livePlans(): Promise<BillingPlans> {
  const response = await fetch(`${apiOrigin}/v1/apps/${APP_SLUG}/billing/plans`, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Chưa tải được bảng giá");
  return BillingPlans.parse(await response.json());
}
