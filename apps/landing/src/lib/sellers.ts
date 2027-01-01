import { type BillingPlans, type BillingProvider, billingProviderNames } from "@app-hub/contracts";

/**
 * Những điều trang pháp lý phải nói về từng cổng. Cổng là bên bán ghi trên biên nhận, nên mỗi cổng có
 * điều khoản và cách liên hệ riêng. Nội dung lấy từ trang điều khoản người mua của chính cổng đó.
 */
interface Seller {
  name: string;
  buyerTerms: string;
  privacy: string;
  support: string;
  refundTerms: string;
  cancel: string;
  dispute: string;
}

export const sellers: Record<BillingProvider, Seller> = {
  polar: {
    name: billingProviderNames.polar,
    buyerTerms: "https://polar.sh/legal/checkout-buyer-terms",
    privacy: "https://polar.sh/legal/privacy-policy",
    support: "support@polar.sh",
    refundTerms: "past subscription periods are generally non-refundable unless the service was not provided or the law requires a refund.",
    cancel: "Confirm the cancellation in Polar.",
    dispute: "If Polar issues a refund to prevent a dispute, it may also cancel the related subscription.",
  },
  dodo: {
    name: billingProviderNames.dodo,
    buyerTerms: "https://dodopayments.com/buyer-terms",
    privacy: "https://dodopayments.com/privacy-policy",
    support: "support@dodopayments.com",
    refundTerms: "refunds are decided case by case, and unused subscription periods are not refunded unless the law requires it.",
    cancel:
      "To keep Pro for the period you’ve paid for, choose to cancel at the next billing date. Cancelling now ends Pro right away. If you ask Dodo Payments to cancel for you, its terms require at least 48 hours before the period ends.",
    dispute: "Dodo Payments asks buyers to contact it before opening a dispute with a bank or card issuer.",
  },
};

/** Cổng đang bán đứng đầu, sau đó là các cổng cũ đã có đơn. */
export const sellersOf = ({ provider, pastProviders }: BillingPlans) =>
  [provider, ...pastProviders.filter((id) => id !== provider)].map((id) => sellers[id]);
