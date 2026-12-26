// Tách chuỗi trước khi chuyển thành số để không làm tròn sai ở chữ số thứ sáu.
export function parseUsd(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;
  if (!/^(?:[0-9]+(?:[.,][0-9]{1,6})?|[.,][0-9]{1,6})$/.test(text)) return NaN;
  const [whole, fraction = ""] = text.split(/[.,]/);
  const micros = Number((whole || "0") + fraction.padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? micros : NaN;
}

export function formatUsd(micros: number | null) {
  if (micros === null) return "";
  if (!Number.isSafeInteger(micros)) return "Chưa hợp lệ";
  const digits = String(Math.abs(micros)).padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0+$/, "");
  return (micros < 0 ? "-" : "") + digits.slice(0, -6) + (fraction ? "," + fraction : "");
}
