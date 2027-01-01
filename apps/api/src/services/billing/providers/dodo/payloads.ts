import { z } from "zod";

/*
 * Chỉ những trường mình dùng. SDK không kiểm tra nội dung trả về, nên phải tự đọc lại trước khi cấp tiền.
 * Trường lạ được bỏ qua để Dodo thêm trường không làm hỏng.
 */
const Time = z.iso.datetime({ offset: true });
const Amount = z.int().nonnegative();
const Metadata = z
  .record(z.string(), z.unknown())
  .nullish()
  .transform((value) => value ?? {});
const Customer = z.object({ customer_id: z.string().min(1) });
const Id = z.string().min(1);

const RefundEntry = z.object({
  refund_id: Id,
  status: z.string(),
  is_partial: z.boolean(),
  amount: Amount.nullish(),
  currency: z.string().nullish(),
});

export const DodoPayment = z.object({
  payment_id: Id,
  business_id: Id,
  created_at: Time,
  status: z.string().nullish(),
  currency: z.string(),
  /** Tiền khách trả, gồm cả thuế. */
  total_amount: Amount,
  tax: Amount.nullish(),
  settlement_amount: Amount,
  settlement_currency: z.string(),
  settlement_fee: Amount.nullish(),
  customer: Customer,
  metadata: Metadata,
  checkout_session_id: z.string().nullish(),
  charge_type: z.string().nullish(),
  subscription_id: z.string().nullish(),
  is_multi_subscription: z.boolean().default(false),
  is_update_payment_method: z.boolean().default(false),
  product_cart: z.array(z.object({ product_id: Id, quantity: z.int() })).nullish(),
  refunds: z.array(RefundEntry).default([]),
  refund_status: z.string().nullish(),
  service_periods: z
    .array(z.object({ subscription_id: Id, starts_at: Time, ends_at: Time, proration_factor: z.string() }))
    .default([]),
});
export type DodoPayment = z.infer<typeof DodoPayment>;

export const DodoSubscription = z.object({
  subscription_id: Id,
  created_at: Time,
  status: z.string(),
  product_id: Id,
  quantity: z.int(),
  customer: Customer,
  metadata: Metadata,
  previous_billing_date: Time,
  next_billing_date: Time,
  cancel_at_next_billing_date: z.boolean(),
  cancelled_at: Time.nullish(),
  expires_at: Time.nullish(),
});
export type DodoSubscription = z.infer<typeof DodoSubscription>;

export const DodoRefund = RefundEntry.extend({
  payment_id: Id,
  business_id: Id,
  created_at: Time,
  reason: z.string().nullish(),
  fee: z.object({ amount: z.int(), currency: z.string() }).nullish(),
});
export type DodoRefund = z.infer<typeof DodoRefund>;

export const DodoDispute = z.object({
  dispute_id: Id,
  business_id: Id,
  payment_id: Id,
  created_at: Time,
  dispute_status: z.string(),
  amount: z.string(),
  currency: z.string(),
  reason: z.string().nullish(),
  fee: z.object({ amount: z.int(), currency: z.string() }).nullish(),
});
export type DodoDispute = z.infer<typeof DodoDispute>;

/** Vỏ chung của webhook, và của sự kiện do đối soát tự tạo. */
export const DodoEvent = z.object({
  type: z.string(),
  timestamp: Time,
  business_id: z.string(),
  data: z.unknown(),
});
