import { PolarClientError, PolarError } from "@polar-sh/sdk";
import DodoPayments from "dodopayments";
import { ProviderUnavailable } from "./types.ts";

/**
 * SDK chép nguyên phản hồi của cổng vào thông báo lỗi, có thể kèm email của khách. Chỉ ghi loại lỗi và mã HTTP.
 */
export function describeError(error: unknown): string {
  if (error instanceof PolarClientError) return `Polar HTTP ${error.statusCode}`;
  if (error instanceof PolarError) return "Lỗi kết nối Polar";
  if (error instanceof DodoPayments.APIError && error.status) return `Dodo Payments HTTP ${error.status}`;
  if (error instanceof DodoPayments.DodoPaymentsError) return "Lỗi kết nối Dodo Payments";
  if (error instanceof ProviderUnavailable) return error.message;
  // Cả lỗi mạng, tham số của Drizzle và lỗi gốc đều có thể chứa dữ liệu riêng.
  return "Không thể xử lý giao dịch";
}
