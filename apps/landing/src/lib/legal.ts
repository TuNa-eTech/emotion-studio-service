/**
 * Số liệu bán hàng hiện trên trang công khai. Phải khớp bản giá đang công bố trong CMS > Thanh toán;
 * đổi giá ở đó thì sửa ở đây rồi build lại landing.
 */
export const pricing = {
  proUsd: "9.99",
  proCredits: 2_800_000,
  creditsPerUsd: 200_000,
  minTopUpUsd: 5,
  maxTopUpUsd: 1_000,
} as const;

export const formatNumber = (value: number) => value.toLocaleString("en-US");

// Chỉ đổi ngày khi công bố chính sách mới. Không dùng ngày build của landing.
export const legal = {
  entity: "Emotion Studio",
  contactEmail: "contact@emotionstudio.dev",
  effectiveDate: "2026-12-28",
  purchaseAge: 18,
  unusedRefundDays: 7,
  buyerTerms: "https://polar.sh/legal/checkout-buyer-terms",
} as const;

export const legalLinks = [
  { href: "/terms/", text: "Terms" },
  { href: "/privacy/", text: "Privacy" },
  { href: "/refunds/", text: "Refunds" },
] as const;
