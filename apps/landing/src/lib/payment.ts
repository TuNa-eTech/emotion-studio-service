import type { BillingProvider } from "@app-hub/contracts";

const polarHosts = ["polar.sh", "sandbox.polar.sh", "checkout.polar.sh", "checkout.sandbox.polar.sh"];
const hosts: Record<BillingProvider, (hostname: string) => boolean> = {
  polar: (hostname) => polarHosts.includes(hostname),
  // Trang thanh toán và trang quản lý của Dodo nằm ở các tên miền con khác nhau.
  dodo: (hostname) => hostname.endsWith(".dodopayments.com"),
};

/** Các cổng trang này mở được, gửi kèm để máy chủ không tạo phiên mà trình duyệt phải từ chối. */
export const supportedProviders = Object.keys(hosts).join(",");

/** Chỉ rời trang tới đúng tên miền của cổng mà máy chủ nói, dù API có trả địa chỉ khác. */
export function paymentDestination(raw: string, provider: BillingProvider): string {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts[provider](url.hostname)) {
    throw new Error("Invalid payment destination");
  }
  return url.href;
}
