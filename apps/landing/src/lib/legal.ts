// Chỉ đổi ngày khi công bố chính sách mới. Không dùng ngày build của landing.
export const legal = {
  entity: "Emotion Studio",
  contactEmail: "contact@emotionstudio.dev",
  effectiveDate: "2027-01-01",
  purchaseAge: 18,
  unusedRefundDays: 7,
} as const;

export const legalLinks = [
  { href: "/terms/", text: "Terms" },
  { href: "/privacy/", text: "Privacy" },
  { href: "/refunds/", text: "Refunds" },
] as const;
