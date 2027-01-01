import { z } from "zod";

/*
 * Chỉ những trường mình dùng. SDK kiểm tra chữ ký và loại sự kiện chứ không kiểm tra nội dung,
 * nên phải tự đọc lại trước khi cấp tiền. Trường lạ được bỏ qua để Polar thêm trường không làm hỏng.
 */
const Time = z.iso.datetime({ offset: true });
const Cents = z.int().nonnegative();
const base = { id: z.string().min(1), created_at: Time, modified_at: Time.nullable() };
const Metadata = z.record(z.string(), z.unknown()).default({});
const Customer = z.object({ external_id: z.string().nullish(), organization_id: z.string() });

const subscriptionFields = {
  ...base,
  status: z.string(),
  current_period_start: Time,
  current_period_end: Time,
  cancel_at_period_end: z.boolean(),
  ended_at: Time.nullable(),
  customer_id: z.string(),
  product_id: z.string(),
  checkout_id: z.string().nullable(),
  metadata: Metadata,
};
/** Thuê bao nằm trong đơn không kèm khách hàng. */
export const EmbeddedSubscription = z.object(subscriptionFields);
export type EmbeddedSubscription = z.infer<typeof EmbeddedSubscription>;
export const PolarSubscription = z.object({ ...subscriptionFields, customer: Customer });
export type PolarSubscription = z.infer<typeof PolarSubscription>;

const OrderBody = z.object({
  ...base,
  status: z.string(),
  paid: z.boolean(),
  subtotal_amount: Cents,
  discount_amount: Cents,
  net_amount: Cents,
  tax_amount: Cents,
  total_amount: Cents,
  refunded_amount: Cents,
  refunded_tax_amount: Cents,
  currency: z.string(),
  billing_reason: z.string(),
  units: z.int().nullish(),
  customer_id: z.string(),
  product_id: z.string().nullable(),
  subscription_id: z.string().nullable(),
  checkout_id: z.string().nullable(),
  platform_fee_amount: Cents,
  platform_fee_currency: z.string().nullish(),
  metadata: Metadata,
  customer: Customer,
  subscription: EmbeddedSubscription.nullable(),
  items: z.array(
    z.object({ amount: z.int(), proration: z.boolean(), start_timestamp: Time.nullish(), end_timestamp: Time.nullish() }),
  ),
});
/** Phí chưa về thì Polar gửi 0. Chỉ coi 0 là số thật khi khách không phải trả đồng nào. */
export const PolarOrder = OrderBody.transform((order) => ({
  ...order,
  platform_fee_amount: order.platform_fee_amount > 0 || order.total_amount === 0 ? order.platform_fee_amount : null,
}));
export type PolarOrder = z.infer<typeof PolarOrder>;

export const PolarRefund = z.object({
  ...base,
  status: z.string(),
  reason: z.string().nullish(),
  amount: Cents,
  tax_amount: Cents,
  currency: z.string(),
  organization_id: z.string(),
  order_id: z.string(),
  dispute: z.object({ id: z.string() }).nullish(),
});
export type PolarRefund = z.infer<typeof PolarRefund>;

export const PolarDispute = z.object({
  ...base,
  status: z.string(),
  reason: z.string().nullish(),
  amount: Cents,
  tax_amount: Cents,
  currency: z.string(),
  order_id: z.string(),
  customer: Customer,
});
export type PolarDispute = z.infer<typeof PolarDispute>;

export const PolarCheckout = z.object({
  ...base,
  status: z.string(),
  organization_id: z.string(),
  expires_at: Time.nullish(),
  metadata: Metadata,
});
export type PolarCheckout = z.infer<typeof PolarCheckout>;

export const PolarEvent = z.object({ type: z.string(), data: z.unknown() });
