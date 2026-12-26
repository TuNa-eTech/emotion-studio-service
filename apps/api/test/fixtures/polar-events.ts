/*
 * Ghi lại từ webhook thật của Polar sandbox (API 2026-10) ngày 2026-12-26, theo đúng thứ tự Polar gửi.
 * Riêng đơn gia hạn và bước ngừng thuê bao cuối cùng được đọc từ API vì lúc đó đã gỡ webhook tạm.
 * Chỉ giữ các trường mình đọc; đã bỏ email, tên, địa chỉ và thẻ. Mỗi bước chỉ ghi phần đổi so với bước trước.
 */
export const PRO_PRODUCT = "2dfc7b1a-1612-4a26-85a0-b5e03e8bba99";
export const TOPUP_PRODUCT = "3be374af-22b3-4b88-8040-72386ec97615";
export const ORGANIZATION = "d1121e64-f215-4cc4-a977-d3cebdd592d6";

type Data = Record<string, unknown> & { id: string; created_at: string; modified_at: string | null };
export interface Recorded {
  type: string;
  data: Data;
}

function record(first: string, base: Data, ...steps: [type: string, change: Partial<Data>][]): Recorded[] {
  let data = base;
  return [{ type: first, data }, ...steps.map(([type, change]) => ({ type, data: (data = { ...data, ...change }) }))];
}

const order = {
  modified_at: null,
  status: "paid",
  paid: true,
  discount_amount: 0,
  tax_amount: 0,
  refunded_amount: 0,
  refunded_tax_amount: 0,
  currency: "usd",
  subscription_id: null,
  subscription: null,
  platform_fee_amount: 0,
  platform_fee_currency: null,
};
const topUp = { ...order, billing_reason: "purchase", product_id: TOPUP_PRODUCT };
const customer = (external_id: string) => ({ external_id, organization_id: ORGANIZATION });
const topUpItem = (amount: number) => [{ amount, proration: false, start_timestamp: null, end_timestamp: null }];

/** Nạp 5 USD: phí về sau 4 giây, hoàn 2 USD rồi hoàn nốt 3 USD. */
export const topUpOrder = record(
  "order.created",
  {
    ...topUp,
    id: "7a53f728-08f6-42c2-8528-c24ad6a7f641",
    created_at: "2026-12-26T08:04:01.611129Z",
    subtotal_amount: 500,
    net_amount: 500,
    total_amount: 500,
    units: 5,
    customer_id: "ad1ad302-9b43-4d38-be72-d0923c840dc2",
    checkout_id: "602787a0-c832-4be8-9bf7-317f7cd1241f",
    metadata: { checkout_ref: "22222222-2222-4222-8222-222222222222" },
    customer: customer("sandbox-user-ai-polar-26"),
    items: topUpItem(500),
  },
  ["order.paid", { modified_at: "2026-12-26T08:04:01.852155Z" }],
  ["order.updated", { modified_at: "2026-12-26T08:04:05.579854Z", platform_fee_amount: 75, platform_fee_currency: "usd" }],
  ["order.refunded", { modified_at: "2026-12-26T08:05:16.605495Z", status: "partially_refunded", refunded_amount: 200 }],
  ["order.refunded", { modified_at: "2026-12-26T08:08:14.005081Z", status: "refunded", refunded_amount: 500 }],
);

const refund = {
  modified_at: null,
  status: "succeeded",
  reason: "customer_request",
  tax_amount: 0,
  currency: "usd",
  organization_id: ORGANIZATION,
  order_id: "7a53f728-08f6-42c2-8528-c24ad6a7f641",
  dispute: null,
};
export const firstRefund = record(
  "refund.created",
  { ...refund, id: "597bacb2-a414-4584-8b8e-d10967e7976d", created_at: "2026-12-26T08:05:16.296583Z", amount: 200 },
  ["refund.updated", { modified_at: "2026-12-26T08:05:17.174571Z" }],
);
export const secondRefund = record("refund.created", {
  ...refund,
  id: "001d7ccd-af90-4a43-a3a9-8d7fab9883cc",
  created_at: "2026-12-26T08:08:13.731774Z",
  amount: 300,
});

const subscriptionBase = {
  id: "ef258b82-b0ed-4f56-aed0-65dcd23817e7",
  created_at: "2026-12-26T08:04:51.594817Z",
  modified_at: null,
  status: "active",
  current_period_start: "2026-12-26T08:04:51.590790Z",
  current_period_end: "2027-01-26T08:04:51.590790Z",
  cancel_at_period_end: false,
  ended_at: null,
  customer_id: "ad1ad302-9b43-4d38-be72-d0923c840dc2",
  product_id: PRO_PRODUCT,
  checkout_id: "6be01b34-aa1e-4dca-afff-e13e04479110",
  metadata: { checkout_ref: "11111111-1111-4111-8111-111111111111" },
};

/** Mua Pro 9,99 USD. Polar gửi `subscription.active` trước khi đơn được thu. */
export const proOrder = record(
  "order.created",
  {
    ...order,
    id: "e173320a-90e7-4f33-832d-70c78509d497",
    created_at: "2026-12-26T08:04:52.339194Z",
    subtotal_amount: 999,
    net_amount: 999,
    total_amount: 999,
    billing_reason: "subscription_create",
    units: null,
    customer_id: subscriptionBase.customer_id,
    product_id: PRO_PRODUCT,
    subscription_id: subscriptionBase.id,
    checkout_id: subscriptionBase.checkout_id,
    metadata: subscriptionBase.metadata,
    customer: customer("sandbox-user-ai-polar-26"),
    subscription: subscriptionBase,
    items: [{ amount: 999, proration: false, start_timestamp: "2026-12-26T08:04:51.590790Z", end_timestamp: "2027-01-26T08:04:51.590790Z" }],
  },
  ["order.paid", { modified_at: "2026-12-26T08:04:52.609814Z" }],
  ["order.updated", { modified_at: "2026-12-26T08:04:56.422235Z", platform_fee_amount: 100, platform_fee_currency: "usd" }],
);

/** Đăng ký, hủy cuối kỳ, bỏ hủy, sang kỳ mới, rồi ngừng ngay (kỳ đầu được rút ngắn để không phải chờ một tháng). */
export const subscription = record(
  "subscription.active",
  { ...subscriptionBase, customer: customer("sandbox-user-ai-polar-26") },
  ["subscription.canceled", { modified_at: "2026-12-26T08:05:14.323266Z", cancel_at_period_end: true }],
  ["subscription.uncanceled", { modified_at: "2026-12-26T08:05:14.963780Z", cancel_at_period_end: false }],
  [
    "subscription.cycled",
    {
      modified_at: "2026-12-26T08:06:47.296587Z",
      current_period_start: "2026-12-26T08:06:46.806000Z",
      current_period_end: "2027-01-26T08:06:46.806000Z",
    },
  ],
  ["subscription.revoked", { modified_at: "2026-12-26T08:23:34.637178Z", status: "canceled", ended_at: "2026-12-26T08:23:34.635991Z" }],
);

/** Đơn gia hạn thật: về sau khi sang kỳ khoảng 15 phút, không có `checkout_id`, có thuế và phí. */
export const renewalOrder = record("order.paid", {
  ...order,
  id: "b88ff617-9c1a-4553-a286-783662840acb",
  created_at: "2026-12-26T08:21:47.179323Z",
  modified_at: "2026-12-26T08:21:52.816876Z",
  subtotal_amount: 999,
  net_amount: 999,
  tax_amount: 100,
  total_amount: 1099,
  billing_reason: "subscription_cycle",
  units: null,
  customer_id: subscriptionBase.customer_id,
  product_id: PRO_PRODUCT,
  subscription_id: subscriptionBase.id,
  checkout_id: null,
  platform_fee_amount: 105,
  metadata: subscriptionBase.metadata,
  customer: customer("sandbox-user-ai-polar-26"),
  subscription: {
    ...subscriptionBase,
    modified_at: "2026-12-26T08:06:47.296587Z",
    current_period_start: "2026-12-26T08:06:46.806000Z",
    current_period_end: "2027-01-26T08:06:46.806000Z",
  },
  items: [{ amount: 999, proration: false, start_timestamp: "2026-12-26T08:06:46.806000Z", end_timestamp: "2027-01-26T08:06:46.806000Z" }],
});

/** Nạp 7 USD rồi khách tranh chấp và thắng. Đơn vẫn ghi `paid`, hoàn 0 đồng. */
export const disputedOrder = record(
  "order.created",
  {
    ...topUp,
    id: "d09ea727-9cca-4c86-b0a7-26e76b458411",
    created_at: "2026-12-26T08:07:14.048173Z",
    subtotal_amount: 700,
    net_amount: 700,
    total_amount: 700,
    units: 7,
    customer_id: "8a24fdf8-ccef-4165-82f6-b83777e15b41",
    checkout_id: "d0ceec82-3a86-49b3-a4bf-d989822ef5d0",
    metadata: { checkout_ref: "44444444-4444-4444-8444-444444444444" },
    customer: customer("sandbox-user-b-ai-polar-26"),
    items: topUpItem(700),
  },
  ["order.paid", { modified_at: "2026-12-26T08:07:14.292029Z" }],
  ["order.updated", { modified_at: "2026-12-26T08:07:18.992608Z", platform_fee_amount: 85, platform_fee_currency: "usd" }],
);
export const dispute = record(
  "dispute.created",
  {
    id: "d8a86598-05d8-4f3d-8068-35d47e5144e5",
    created_at: "2026-12-26T08:07:18.114687Z",
    modified_at: "2026-12-26T08:07:18.202433Z",
    status: "needs_response",
    reason: "fraudulent",
    amount: 700,
    tax_amount: 0,
    currency: "usd",
    order_id: "d09ea727-9cca-4c86-b0a7-26e76b458411",
    customer: customer("sandbox-user-b-ai-polar-26"),
  },
  ["dispute.updated", { modified_at: "2026-12-26T08:08:12.140750Z", status: "lost" }],
);
