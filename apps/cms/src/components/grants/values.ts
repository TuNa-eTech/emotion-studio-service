import type { ManualGrant } from "@app-hub/contracts";

export const base = (app: string) => "/apps/" + app + "/manual-grants";
export const day = (d: Date) =>
  [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");

export function extendDay(current: string, days: number) {
  const today = day(new Date());
  const end = new Date((current > today ? current : today) + "T12:00:00");
  end.setDate(end.getDate() + days);
  return day(end);
}

// Không làm tròn số tiền bằng số thực. Lưu USD theo cent, VND theo đồng.
export function paymentAmount(text: string, currency: string) {
  const value = text.trim();
  if (currency === "VND") return /^\d+$/.test(value) ? Number(value) : NaN;
  const parts = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(value);
  return parts ? Number(parts[1] + (parts[2] ?? "").padEnd(2, "0")) : NaN;
}

export function money(p: Pick<NonNullable<ManualGrant["payment"]>, "currency" | "amountMinor">) {
  return new Intl.NumberFormat("vi-VN", { style: "currency", currency: p.currency }).format(
    p.amountMinor / (p.currency === "USD" ? 100 : 1),
  );
}
