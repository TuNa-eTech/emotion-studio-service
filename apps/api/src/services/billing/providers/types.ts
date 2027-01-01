import type {
  BillingEnvironment,
  BillingProduct,
  BillingProvider,
  CheckoutKind,
  OfferCheck,
  OfferValues,
} from "@app-hub/contracts";

/*
 * Phần chung mà mọi cổng thanh toán phải đáp ứng. Sổ tiền, cấp quyền và đối soát chỉ biết các kiểu ở đây;
 * tên trường, trạng thái và cách gọi riêng của từng cổng nằm trong thư mục của cổng đó.
 */

/** Một tài khoản bán hàng ở một cổng. Đơn của tài khoản khác không bao giờ cấp quyền. */
export interface Scope {
  provider: BillingProvider;
  environment: BillingEnvironment;
  organizationId: string;
}

interface Base {
  id: string;
  created_at: string;
  /** Mốc của bản này, so sánh được qua `stamp`. Bản có mốc cũ hơn không được ghi đè. */
  modified_at: string | null;
}
/** `external_id` là mã người dùng của hệ thống mình, do chính máy chủ gửi đi lúc tạo phiên mua. */
interface Customer {
  external_id?: string | null | undefined;
  organization_id: string;
}
type Metadata = Record<string, unknown>;

export interface EmbeddedSubscription extends Base {
  status: string;
  current_period_start: string;
  current_period_end: string;
  cancel_at_period_end: boolean;
  ended_at: string | null;
  customer_id: string;
  product_id: string;
  checkout_id: string | null;
  metadata: Metadata;
}
export interface ProviderSubscription extends EmbeddedSubscription {
  customer: Customer;
}

/** Tiền là cent. `net_amount` là giá sau giảm giá, chưa gồm thuế; mọi phép tính hoàn tiền dựa vào số này. */
export interface ProviderOrder extends Base {
  status: string;
  paid: boolean;
  subtotal_amount: number;
  discount_amount: number;
  net_amount: number;
  tax_amount: number;
  total_amount: number;
  refunded_amount: number;
  refunded_tax_amount: number;
  currency: string;
  /** `subscription_create`, `subscription_cycle` hoặc `purchase`. Loại khác không tự cấp quyền. */
  billing_reason: string;
  units?: number | null | undefined;
  customer_id: string;
  product_id: string | null;
  subscription_id: string | null;
  checkout_id: string | null;
  /** null khi cổng chưa báo phí. Không được hiểu là 0. */
  platform_fee_amount: number | null;
  metadata: Metadata;
  customer: Customer;
  subscription: EmbeddedSubscription | null;
  items: {
    amount: number;
    proration: boolean;
    start_timestamp?: string | null | undefined;
    end_timestamp?: string | null | undefined;
  }[];
}

interface Adjustment extends Base {
  status: string;
  reason?: string | null | undefined;
  /** Phần tiền trả lại chưa gồm thuế, cùng cách tính với `net_amount` của đơn. */
  amount: number;
  tax_amount: number;
  currency: string;
  order_id: string;
  /** Phí của cổng cho lần này, nếu cổng có báo. */
  fee_amount?: number | null | undefined;
}
export interface ProviderRefund extends Adjustment {
  organization_id: string;
  dispute?: { id: string } | null | undefined;
}
export interface ProviderDispute extends Adjustment {
  customer: Customer;
}

export interface ProviderCheckout extends Base {
  /** `open`, `confirmed`, `succeeded`, `expired` hoặc `failed`. */
  status: string;
  organization_id: string;
  expires_at?: string | null | undefined;
  metadata: Metadata;
}

/** Trạng thái tranh chấp làm khách mất quyền dùng lô: đang mở, hoặc đã thua. */
export const DISPUTE_OPEN = new Set(["needs_response", "under_review"]);
/** Tranh chấp thua thì đơn vẫn ghi "paid" và hoàn 0 đồng, nên phải tính từ chính tranh chấp. */
export const DISPUTE_LOST = new Set(["lost", "prevented"]);

/** Một mục đã đọc từ cổng, sẵn sàng áp vào sổ. */
export type Change =
  | { resource: "order"; value: ProviderOrder }
  | { resource: "subscription"; value: ProviderSubscription }
  | { resource: "refund"; value: ProviderRefund }
  | { resource: "dispute"; value: ProviderDispute }
  | { resource: "checkout"; value: ProviderCheckout };

/** Điều một sự kiện sẽ lấy lại nếu được áp. Dùng để tạm khóa đúng lô ngay lúc nhận. */
export type Claim =
  | { on: "adjustment"; kind: "refund" | "dispute"; polarId: string; polarOrderId: string; modified: string }
  | {
      on: "order";
      polarOrderId: string;
      modified: string;
      refundedCents: number;
      customerId: string;
      userId: string;
      subscriptionId: string | null;
      productId: string | null;
    }
  | { on: "subscription"; polarSubscriptionId: string; modified: string; customerId: string; userId: string; endedAt: Date };

/** Các mã trong sự kiện dùng để tìm chủ của nó. Không có email hay tên sản phẩm. */
export interface References {
  id: string;
  resource: Change["resource"];
  /** Với hoàn tiền và tranh chấp. */
  orderId?: string | undefined;
  checkoutIds: (string | null | undefined)[];
  refs: unknown[];
  /** Thuê bao đã biết cũng chỉ ra được chủ, khi đơn gia hạn không mang mã phiên mua. */
  subscriptionId?: string | null | undefined;
}

/** Phần không cần khóa: đọc sự kiện đã lưu và kiểm tra địa chỉ. */
export interface ProviderModule {
  id: BillingProvider;
  name: string;
  references(scope: Scope, type: string, data: unknown): References | null;
  /** `payload` là nội dung đầy đủ của sự kiện, gồm cả vỏ. */
  claim(scope: Scope, type: string, payload: unknown): Claim | null;
  assertUrl(url: string, environment: BillingEnvironment): string;
}

export type Resource = "orders" | "subscriptions" | "refunds" | "disputes";

/** Những gì đang giữ trong D1 của một mục, đủ để biết bên cổng có gì mới. */
export interface LocalState {
  at: string;
  status: string;
  feeCents?: number | null;
  netCents?: number;
  refundedCents?: number;
  periodEnd?: Date;
  cancelAtPeriodEnd?: boolean;
}

/** Một mục đọc từ danh sách của cổng, chưa áp vào sổ. */
export interface Item {
  id: string;
  createdAt: string;
  /** Nội dung lưu vào hộp thư. */
  data: unknown;
  /** Bản đang giữ đã đủ mới, không cần đọc lại. */
  known(local: LocalState): boolean;
  /** Cùng một phiên bản của một mục chỉ vào hộp thư một lần. */
  version: string;
}

export interface StoredEvent {
  type: string;
  body: string;
  signedAt: number | null;
}

export interface NewCheckout {
  /** Mã phiên mua của mình. Đơn trả về phải mang đúng mã này. */
  ref: string;
  user: { id: string; email: string };
  productId: string;
  kind: CheckoutKind;
  units: number | null;
  minUnits: number | null;
  maxUnits: number | null;
  returnUrl: string;
  /** Gọi trước khi thử lại lần hai, để chắc chắn vẫn còn được bán. Ném lỗi thì dừng. */
  recheck: () => Promise<void>;
}

export interface ProductIds {
  proProductId: string | null;
  topUpProductId: string | null;
}
export type Problem = OfferCheck["problems"][number];

/** Một cổng đã có cấu hình. Chỉ các hàm ở đây mới gọi ra ngoài. */
export interface Gateway extends Scope {
  readonly name: string;
  /** Có khóa API dùng được. */
  readonly canCall: boolean;
  /** Có khóa để kiểm tra chữ ký webhook. */
  readonly canReceive: boolean;
  /** Kiểm tra chữ ký trên đúng chuỗi byte nhận được. null khi đúng chữ ký nhưng sự kiện không liên quan. */
  verify(headers: Headers, body: string): Promise<{ type: string; data: unknown } | null>;
  /** Đọc một sự kiện đã lưu thành các thay đổi, theo thứ tự phải áp. */
  resolve(event: StoredEvent): Promise<Change[]>;
  /** Hỏi thẳng cổng một mục còn thiếu. */
  fetch(resource: "order" | "subscription", id: string): Promise<Extract<Change, { resource: "order" | "subscription" }>>;
  /** Mới trước. `page` bắt đầu từ 1. */
  list(resource: Resource, page: number): Promise<{ items: Item[]; last: boolean }>;
  find(resource: Resource, ids: string[]): Promise<Item[]>;
  findSubscription(id: string): Promise<{ item: Item; value: ProviderSubscription }>;
  /** Vỏ của sự kiện do đối soát tự tạo. */
  wrap(resource: Resource, item: Item): { type: string; body: string };
  getCheckout(id: string): Promise<ProviderCheckout>;
  createCheckout(input: NewCheckout): Promise<{ checkout: ProviderCheckout; url: string }>;
  createPortal(customerId: string, returnUrl: string): Promise<string>;
  listProducts(): Promise<BillingProduct[]>;
  /** Đối chiếu sản phẩm với bảng giá. Không sửa gì ở cả hai bên. */
  checkProducts(ids: ProductIds, values: OfferValues): Promise<Problem[]>;
  /** Tạo hai sản phẩm đúng theo bảng giá. Cổng không hỗ trợ thì bỏ trống. */
  createProducts?(values: OfferValues, label: string): Promise<{ proProductId: string; topUpProductId: string }>;
}

/** Cổng đã kết nối nhưng khóa không dùng được. Lỗi cấu hình, không phải lỗi của đơn: chờ bao lâu cũng không bỏ. */
export class ProviderUnavailable extends Error {
  constructor(name: string) {
    super(`Chưa có khóa để hỏi ${name}`);
  }
}

/** Giá một đơn vị nạp: đúng 1 USD. */
export const UNIT_CENTS = 100;
