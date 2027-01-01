import type { EmbeddedSubscription, ProviderDispute, ProviderOrder, ProviderRefund, ProviderSubscription } from "../types.ts";
import type { DodoDispute, DodoPayment, DodoRefund, DodoSubscription } from "./payloads.ts";

/*
 * Đổi cách ghi của Dodo sang cách ghi chung. Hai điểm khác Polar cần nhớ:
 * - Dodo báo tiền đã gồm thuế; sổ của mình tính theo tiền chưa gồm thuế.
 * - Dodo không ghi mốc sửa trên từng mục, nên `at` là lúc bắt đầu đọc mục đó qua API.
 */
const SUBSCRIPTION_STATUS: Record<string, string> = {
  pending: "incomplete",
  active: "active",
  past_due: "past_due",
  on_hold: "past_due",
  paused: "paused",
  cancelled: "canceled",
  expired: "canceled",
  failed: "incomplete_expired",
};
/** Trạng thái lạ giữ nguyên tên: nó không nằm trong danh sách đã kết thúc nên vẫn chặn mua thuê bao thứ hai. */
export const subscriptionStatus = (status: string) => SUBSCRIPTION_STATUS[status] ?? status;

const DISPUTE_STATUS: Record<string, string> = {
  dispute_opened: "needs_response",
  dispute_challenged: "under_review",
  dispute_won: "won",
  dispute_cancelled: "won",
  dispute_lost: "lost",
  dispute_accepted: "lost",
  // Quá hạn trả lời thì Dodo đóng tranh chấp và trả tiền cho khách.
  dispute_expired: "lost",
};
export const disputeStatus = (status: string) => DISPUTE_STATUS[status] ?? status;

const HOUR_MS = 3_600_000;
/** Lúc quyền thật sự dừng, hoặc null khi thuê bao còn chạy, kể cả khi đã hẹn ngừng cuối kỳ. */
export function endedAt(subscription: DodoSubscription, now: string): string | null {
  const { status, cancelled_at, next_billing_date, expires_at, cancel_at_next_billing_date } = subscription;
  if (status === "cancelled") {
    // `cancelled_at` có thể là lúc khách đặt lịch ngừng. Đã tới cuối kỳ thì khách được dùng trọn kỳ đó.
    const finished = cancel_at_next_billing_date && Date.parse(next_billing_date) <= Date.parse(now) + HOUR_MS;
    return finished ? next_billing_date : (cancelled_at ?? now);
  }
  if (status === "expired") return expires_at ?? next_billing_date;
  if (status === "failed") return cancelled_at ?? subscription.created_at;
  return null;
}

/** Mã của mình gắn với một khoản tiền. `checkoutId` là mã phiên bên Dodo, dùng khi metadata không có. */
export interface Origin {
  metadata: Record<string, unknown>;
  checkoutId: string | null;
}
const userRef = ({ metadata }: Origin) => (typeof metadata["user_ref"] === "string" ? metadata["user_ref"] : null);

export const toEmbedded = (subscription: DodoSubscription, origin: Origin, at: string): EmbeddedSubscription => ({
  id: subscription.subscription_id,
  created_at: subscription.created_at,
  modified_at: at,
  status: subscriptionStatus(subscription.status),
  current_period_start: subscription.previous_billing_date,
  current_period_end: subscription.next_billing_date,
  cancel_at_period_end: subscription.cancel_at_next_billing_date,
  ended_at: endedAt(subscription, at),
  customer_id: subscription.customer.customer_id,
  product_id: subscription.product_id,
  checkout_id: origin.checkoutId,
  metadata: origin.metadata,
});
export const toSubscription = (
  subscription: DodoSubscription,
  origin: Origin,
  accountId: string,
  at: string,
): ProviderSubscription => ({
  ...toEmbedded(subscription, origin, at),
  customer: { external_id: userRef(origin), organization_id: accountId },
});

const tax = (payment: DodoPayment) => payment.tax ?? 0;
const net = (payment: DodoPayment) => payment.total_amount - tax(payment);
const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Tách phần trả lại đã gồm thuế thành tiền hàng và thuế, theo đúng tỷ lệ của đơn. Tiền hàng làm tròn xuống, có lợi cho khách. */
export function split(payment: DodoPayment, gross: number | null | undefined, currency: string | null | undefined, whole: boolean) {
  const full = { amount: net(payment), tax_amount: tax(payment) };
  if (whole) return full;
  // Dodo có thể ghi số tiền hoàn theo tiền khách trả hoặc theo tiền đối soát.
  const base =
    !currency || same(currency, payment.currency)
      ? payment.total_amount
      : same(currency, payment.settlement_currency)
        ? payment.settlement_amount
        : 0;
  if (gross === null || gross === undefined || base <= 0) throw new Error("dodo returned amount is unreadable");
  if (gross >= base) return full;
  return { amount: Math.floor((net(payment) * gross) / base), tax_amount: Math.floor((tax(payment) * gross) / base) };
}

const usd = (fee: { amount: number; currency: string } | null | undefined) =>
  fee && same(fee.currency, "usd") && fee.amount >= 0 ? fee.amount : null;

export function toRefund(refund: DodoRefund, payment: DodoPayment, at: string): ProviderRefund {
  const done = refund.status === "succeeded";
  return {
    id: refund.refund_id,
    created_at: refund.created_at,
    modified_at: at,
    status: refund.status,
    reason: refund.reason,
    // Lần hoàn chưa xong có thể chưa ghi số tiền. Nó chưa trừ gì nên để 0, xong thì đọc lại.
    ...(done || refund.amount != null
      ? split(payment, refund.amount, refund.currency, !refund.is_partial)
      : { amount: 0, tax_amount: 0 }),
    currency: payment.currency.toLowerCase(),
    organization_id: refund.business_id,
    order_id: refund.payment_id,
    dispute: null,
    fee_amount: usd(refund.fee),
  };
}

/** Dodo gửi số tiền tranh chấp dạng chữ, theo đơn vị nhỏ nhất. Có dấu chấm thì đó là đơn vị lớn. */
function disputedAmount(amount: string): number {
  const value = Number(amount);
  if (!amount.trim() || !Number.isFinite(value) || value < 0) throw new Error("dodo dispute amount is unreadable");
  return Math.round(amount.includes(".") ? value * 100 : value);
}
export function toDispute(dispute: DodoDispute, payment: DodoPayment, accountId: string, at: string): ProviderDispute {
  return {
    id: dispute.dispute_id,
    created_at: dispute.created_at,
    modified_at: at,
    status: disputeStatus(dispute.dispute_status),
    reason: dispute.reason,
    ...split(payment, disputedAmount(dispute.amount), dispute.currency, false),
    currency: payment.currency.toLowerCase(),
    order_id: dispute.payment_id,
    customer: { organization_id: accountId },
    fee_amount: usd(dispute.fee),
  };
}

const REASON: Record<string, string> = { new: "subscription_create", renewal: "subscription_cycle" };

export function toOrder(
  payment: DodoPayment,
  subscription: DodoSubscription | null,
  origin: Origin,
  at: string,
): ProviderOrder {
  const returned =
    payment.refund_status === "full"
      ? split(payment, null, null, true)
      : payment.refunds
          .filter(({ status }) => status === "succeeded")
          .map((refund) => split(payment, refund.amount, refund.currency, !refund.is_partial))
          .reduce((sum, part) => ({ amount: sum.amount + part.amount, tax_amount: sum.tax_amount + part.tax_amount }), {
            amount: 0,
            tax_amount: 0,
          });
  const [line, ...more] = payment.product_cart ?? [];
  const single = more.length === 0 ? line : undefined;
  const periods = payment.service_periods.filter(({ subscription_id }) => subscription_id === payment.subscription_id);
  return {
    id: payment.payment_id,
    created_at: payment.created_at,
    modified_at: at,
    status: returned.amount === 0 ? "paid" : returned.amount >= net(payment) ? "refunded" : "partially_refunded",
    paid: payment.status === "succeeded",
    // Phiên mua không cho dùng mã giảm giá, nên giá trên đơn phải đúng bằng giá đã chốt.
    subtotal_amount: net(payment),
    discount_amount: 0,
    net_amount: net(payment),
    tax_amount: tax(payment),
    total_amount: payment.total_amount,
    refunded_amount: Math.min(returned.amount, net(payment)),
    refunded_tax_amount: Math.min(returned.tax_amount, tax(payment)),
    currency: payment.currency.toLowerCase(),
    billing_reason: payment.is_multi_subscription
      ? "multi_subscription"
      : payment.subscription_id
        ? (REASON[payment.charge_type ?? ""] ?? payment.charge_type ?? "unknown")
        : "purchase",
    units: payment.subscription_id ? null : (single?.quantity ?? null),
    customer_id: payment.customer.customer_id,
    // Đơn thuê bao không kèm giỏ hàng; sản phẩm nằm ở thuê bao.
    product_id: subscription?.product_id ?? single?.product_id ?? null,
    subscription_id: payment.subscription_id ?? null,
    checkout_id: payment.checkout_session_id ?? origin.checkoutId,
    platform_fee_amount: same(payment.settlement_currency, "usd") ? (payment.settlement_fee ?? null) : null,
    metadata: origin.metadata,
    customer: { external_id: userRef(origin), organization_id: payment.business_id },
    subscription: subscription && toEmbedded(subscription, origin, at),
    items: periods.map(({ starts_at, ends_at, proration_factor }) => ({
      amount: net(payment),
      proration: Number(proration_factor) !== 1,
      start_timestamp: starts_at,
      end_timestamp: ends_at,
    })),
  };
}
