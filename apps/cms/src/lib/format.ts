const date = new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" });
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

export const formatNumber = number.format;
export const formatRate = new Intl.NumberFormat("vi-VN", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format;

export const formatDate = (value: string | null) => (value ? date.format(new Date(value)) : "Chưa có");

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${number.format(bytes / 1024)} KB`;
  return `${number.format(bytes / 1024 / 1024)} MB`;
}

const day = new Intl.DateTimeFormat("vi-VN", { day: "2-digit", month: "2-digit", year: "numeric" });
export const formatDay = (value: string) => day.format(new Date(value));
