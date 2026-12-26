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

/**
 * Những điều chỉ chủ dự án quyết định được. `null` nghĩa là chưa chốt: trang hiện chỗ trống có đánh dấu,
 * kèm ghi chú bản nháp và noindex. Không điền giá trị phỏng đoán. Điền đủ rồi mới đưa lên production.
 */
export const legal: Record<LegalFact, string | null> = {
  entity: null,
  address: null,
  contactEmail: null,
  minimumAge: null,
  refundTerms: null,
  aiProviders: null,
  recordRetention: null,
  liability: null,
  governingLaw: null,
  /** Dạng YYYY-MM-DD. */
  effectiveDate: null,
};

type LegalFact =
  | "entity"
  | "address"
  | "contactEmail"
  | "minimumAge"
  | "refundTerms"
  | "aiProviders"
  | "recordRetention"
  | "liability"
  | "governingLaw"
  | "effectiveDate";

export const isDraft = Object.values(legal).includes(null);
