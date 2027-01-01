import { z } from "zod";
import { User } from "./accounts.ts";
import { Id, Timestamp } from "./common.ts";

/** Tiền trong đơn hàng luôn là cent USD nguyên. */
const Cents = z.int().nonnegative();
const Credits = z.int().nonnegative();
const Count = z.int().nonnegative();
const Reason = z.string().trim().min(3).max(500);

export const BillingEnvironment = z.enum(["sandbox", "production"]);
export type BillingEnvironment = z.infer<typeof BillingEnvironment>;

/** Các cổng thanh toán hệ thống biết dùng. Thêm cổng mới thì thêm mã ở đây trước. */
export const BillingProvider = z.enum(["polar", "dodo"]);
export type BillingProvider = z.infer<typeof BillingProvider>;
/** Tên để hiện cho người đọc. Cổng này là bên bán ghi trên hóa đơn của khách. */
export const billingProviderNames: Record<BillingProvider, string> = { polar: "Polar", dodo: "Dodo Payments" };

/**
 * Các cổng mà app gọi tới mở được, cách nhau bằng dấu phẩy. Bản app cũ không gửi trường này và chỉ mở được
 * trang của Polar, nên thiếu thì hiểu là `polar`. Tên lạ được bỏ qua để app mới hơn máy chủ vẫn dùng được.
 */
export const ClientProviders = z.object({ providers: z.string().max(200).optional() });
export const clientProviders = (value: string | undefined): BillingProvider[] =>
  (value ?? "polar").split(",").flatMap((name) => BillingProvider.safeParse(name.trim()).data ?? []);

export const CheckoutKind = z.enum(["pro", "topup"]);
export type CheckoutKind = z.infer<typeof CheckoutKind>;

/** Giá đang bán. `enabled` là false thì chỉ hiện giá, ẩn nút mua. */
export const BillingOffers = z
  .object({
    enabled: z.boolean(),
    /** Cổng đang dùng để bán. */
    provider: BillingProvider,
    providerName: z.string(),
    currency: z.literal("usd"),
    proPriceCents: Cents,
    proCredits: Credits,
    minTopUpUsd: Count,
    maxTopUpUsd: Count,
    creditsPerUsd: Credits,
  })
  .meta({ id: "BillingOffers" });
export type BillingOffers = z.infer<typeof BillingOffers>;

/** Giá công khai cho trang bán hàng. Không cần đăng nhập, không cho biết gì về người dùng. */
export const BillingPlans = BillingOffers.omit({ enabled: true })
  .extend({
    /** Đang mở bán cho mọi người. Đợt bán thử cho nhóm riêng vẫn là false. */
    onSale: z.boolean(),
    /** Cổng không còn bán nhưng đã có đơn. Trang pháp lý vẫn phải nêu tên. */
    pastProviders: z.array(BillingProvider),
  })
  .meta({ id: "BillingPlans" });
export type BillingPlans = z.infer<typeof BillingPlans>;

/** Giá, số credit và tài khoản do máy chủ quyết định, nên trường lạ bị từ chối thay vì bỏ qua. */
export const CreateCheckout = z
  .strictObject({
    /** Tạo một lần cho mỗi lần bấm nút. Gửi lại cùng mã thì nhận lại đúng phiên cũ. */
    requestKey: z.uuid(),
    kind: CheckoutKind,
    /** Số USD nguyên muốn nạp. Bỏ trống thì khách chọn trên trang thanh toán nếu cổng hỗ trợ, không thì nạp mức tối thiểu. */
    units: z.int().positive().max(1_000_000).optional(),
  })
  .refine(({ kind, units }) => kind === "topup" || units === undefined, { path: ["units"], message: "Pro không có số lượng" })
  .meta({ id: "CreateCheckout" });
export type CreateCheckout = z.infer<typeof CreateCheckout>;

export const CheckoutSession = z.object({ id: Id, url: z.url(), provider: BillingProvider }).meta({ id: "CheckoutSession" });
export type CheckoutSession = z.infer<typeof CheckoutSession>;

/**
 * - `open`: chưa thanh toán.
 * - `processing`: cổng đã nhận thanh toán, đang chờ đơn đã thu.
 * - `paid`: đã cấp quyền và credit.
 * - `review`: đơn cần nhân sự kiểm tra; không mua lại.
 */
export const CheckoutStatus = z.enum(["open", "processing", "paid", "review", "expired", "failed"]);
export type CheckoutStatus = z.infer<typeof CheckoutStatus>;

export const CheckoutState = z
  .object({ id: Id, status: CheckoutStatus, kind: CheckoutKind, credits: Credits.nullable() })
  .meta({ id: "CheckoutState" });
export type CheckoutState = z.infer<typeof CheckoutState>;

export const PortalSession = z.object({ url: z.url(), provider: BillingProvider }).meta({ id: "PortalSession" });
export type PortalSession = z.infer<typeof PortalSession>;

/* Phần dưới chỉ dành cho CMS. */

export const OfferValues = z.strictObject({
  proProductId: z.uuid().nullable(),
  proPriceCents: Cents.min(50).max(1_000_000),
  proCredits: z.int().positive().max(1_000_000_000),
  topUpProductId: z.uuid().nullable(),
  creditsPerUsd: z.int().positive().max(1_000_000_000),
  minTopUpUsd: z.int().positive().max(1_000_000),
  maxTopUpUsd: z.int().positive().max(1_000_000),
  /** Phí dự kiến khi Polar chưa báo phí thật: phần vạn (650 = 6,5%) cộng số cent cố định. Cổng khác có phí riêng trong `OfferLink`. */
  feeEstimateBps: Count.max(10_000),
  feeEstimateFixedCents: Cents.max(10_000),
});
export type OfferValues = z.infer<typeof OfferValues>;

export const OfferStatus = z.enum(["draft", "published", "retired"]);
export type OfferStatus = z.infer<typeof OfferStatus>;

/** Mã sản phẩm bên cổng. Chỉ là mã để gửi đi, không dùng để tính tiền. */
const ProductId = z.string().trim().min(1).max(100).regex(/^[\w-]+$/, "Mã sản phẩm không hợp lệ");
const FeeEstimate = {
  feeEstimateBps: Count.max(10_000),
  feeEstimateFixedCents: Cents.max(10_000),
};

/** Một bản giá nối với sản phẩm của một cổng. Giá vẫn nằm ở bản giá; ở đây chỉ có mã sản phẩm và phí dự kiến. */
export const OfferLink = z.object({
  provider: BillingProvider,
  proProductId: z.string().nullable(),
  topUpProductId: z.string().nullable(),
  ...FeeEstimate,
  /** Lần đối chiếu đạt gần nhất. null khi chưa đối chiếu. */
  checkedAt: Timestamp.nullable(),
});
export type OfferLink = z.infer<typeof OfferLink>;
export const SetOfferLink = z.strictObject({
  proProductId: ProductId,
  topUpProductId: ProductId,
  ...FeeEstimate,
  reason: Reason,
});
export type SetOfferLink = z.infer<typeof SetOfferLink>;

export const BillingOffer = z
  .object({
    id: Id,
    version: z.int().positive(),
    status: OfferStatus,
    revision: z.int().positive(),
    environment: BillingEnvironment,
    /** Bản chuẩn bị chưa gắn tổ chức, chỉ sao chép khi kết nối Polar. */
    unbound: z.boolean(),
    values: OfferValues,
    /** Sản phẩm ở các cổng ngoài Polar. Sản phẩm Polar nằm trong `values`. */
    links: z.array(OfferLink),
    updatedBy: z.string(),
    reason: z.string(),
    publishedBy: z.string().nullable(),
    publishedAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: "BillingOffer" });
export type BillingOffer = z.infer<typeof BillingOffer>;

const offerOrder = ({ values }: { values: OfferValues }) => values.minTopUpUsd <= values.maxTopUpUsd;
const offerOrderError = { path: ["values", "minTopUpUsd"], message: "Mức tối thiểu lớn hơn mức tối đa" };
export const CreateOffer = z.strictObject({ values: OfferValues, reason: Reason }).refine(offerOrder, offerOrderError);
export type CreateOffer = z.infer<typeof CreateOffer>;
export const UpdateOffer = z
  .strictObject({ revision: z.int().positive(), values: OfferValues, reason: Reason })
  .refine(offerOrder, offerOrderError);
export type UpdateOffer = z.infer<typeof UpdateOffer>;
export const PublishOffer = z.strictObject({ revision: z.int().positive(), reason: Reason });
export type PublishOffer = z.infer<typeof PublishOffer>;

/** Kết quả đối chiếu với cổng thanh toán. Còn một mục sai thì không công bố được. */
export const OfferCheck = z
  .object({ provider: BillingProvider, ok: z.boolean(), checkedAt: Timestamp, problems: z.array(z.object({ field: z.string(), message: z.string() })) })
  .meta({ id: "OfferCheck" });
export type OfferCheck = z.infer<typeof OfferCheck>;

export const SetSales = z.strictObject({ enabled: z.boolean(), reason: Reason });
export type SetSales = z.infer<typeof SetSales>;
export const WithReason = z.strictObject({ reason: Reason });
export type WithReason = z.infer<typeof WithReason>;

export const BillingOverview = z
  .object({
    environment: BillingEnvironment,
    /** Cổng đang dùng để bán. Khóa và tài khoản bên dưới là của cổng này. */
    provider: BillingProvider,
    providerName: z.string(),
    organizationId: z.string(),
    /** Từng điều kiện để bán. Thiếu điều kiện nào thì `selling` là false. */
    selling: z.boolean(),
    allowedByConfig: z.boolean(),
    apiTokenSet: z.boolean(),
    webhookSecretSet: z.boolean(),
    ledgerReady: z.boolean(),
    salesEnabled: z.boolean(),
    published: BillingOffer.nullable(),
    pendingEvents: Count,
    openIssues: Count,
    lastReconciledAt: Timestamp.nullable(),
  })
  .meta({ id: "BillingOverview" });
export type BillingOverview = z.infer<typeof BillingOverview>;

/** Sản phẩm ở cổng thanh toán để chọn khi soạn bảng giá. */
export const BillingProduct = z
  .object({
    id: z.string(),
    name: z.string(),
    interval: z.string().nullable(),
    /** Giá cố định, hoặc giá một đơn vị. null khi cổng dùng cách tính giá khác. */
    unitCents: z.number().nullable(),
  })
  .meta({ id: "BillingProduct" });
export type BillingProduct = z.infer<typeof BillingProduct>;

/**
 * - `disconnected`: chưa có khóa.
 * - `incomplete`: có khóa nhưng còn thiếu bước ở `missing`.
 * - `ready`: đủ điều kiện để chuyển sang bán.
 * - `active`: đang dùng để bán.
 * - `serving`: không bán mới, chỉ phục vụ khách cũ.
 */
export const BillingProviderState = z.enum(["disconnected", "incomplete", "ready", "active", "serving"]);
export type BillingProviderState = z.infer<typeof BillingProviderState>;
export const BillingProviderStep = z.enum(["key", "webhook", "offer", "products"]);
export type BillingProviderStep = z.infer<typeof BillingProviderStep>;

/** Một cổng thanh toán trong CMS. Không bao giờ trả khóa, kể cả bản đã mã hóa. */
export const BillingProviderCard = z
  .object({
    id: BillingProvider,
    name: z.string(),
    environment: BillingEnvironment,
    state: BillingProviderState,
    /** Đang được chọn cho các lần mua mới, kể cả khi còn thiếu bước. */
    selected: z.boolean(),
    missing: z.array(BillingProviderStep),
    /** `cms`: khóa nhập trong CMS. `worker`: khóa đặt lúc deploy, CMS không sửa được. */
    keySource: z.enum(["cms", "worker"]),
    accountId: z.string().nullable(),
    fingerprint: z.string().nullable(),
    webhookUrl: z.url(),
    /** false khi cổng không gọi tới được địa chỉ này, ví dụ máy local. */
    webhookReachable: z.boolean(),
    changedBy: z.string().nullable(),
    changedAt: Timestamp.nullable(),
    /** Khách đang có thuê bao chạy ở cổng này. Phải còn kết nối để nhận gia hạn và hoàn tiền. */
    liveSubscriptions: Count,
    orders: Count,
    pendingEvents: Count,
    lastEventAt: Timestamp.nullable(),
    lastReconciledAt: Timestamp.nullable(),
  })
  .meta({ id: "BillingProviderCard" });
export type BillingProviderCard = z.infer<typeof BillingProviderCard>;

/** Kết quả hỏi thẳng cổng xem khóa và webhook còn dùng được không. */
export const BillingProviderCheck = z
  .object({ provider: BillingProvider, ok: z.boolean(), checkedAt: Timestamp, problems: z.array(z.string()) })
  .meta({ id: "BillingProviderCheck" });
export type BillingProviderCheck = z.infer<typeof BillingProviderCheck>;

/** Khóa API dán trong CMS. Bỏ trống khóa webhook thì bấm tạo webhook ở bước sau. */
export const SetProviderKey = z.strictObject({
  apiKey: z.string().trim().min(10).max(500),
  webhookSecret: z
    .string()
    .trim()
    .regex(/^whsec_[A-Za-z0-9+/=_-]{16,200}$/, "Khóa webhook phải bắt đầu bằng whsec_")
    .optional(),
  reason: Reason,
});
export type SetProviderKey = z.infer<typeof SetProviderKey>;
export const SetActiveProvider = z.strictObject({ provider: BillingProvider, reason: Reason });
export type SetActiveProvider = z.infer<typeof SetActiveProvider>;

/** Trạng thái cấp quyền của đơn, tách khỏi trạng thái thu tiền bên cổng. */
export const FulfillmentStatus = z.enum(["waiting", "granted", "review", "not_granted"]);
export type FulfillmentStatus = z.infer<typeof FulfillmentStatus>;

export const BillingOrder = z
  .object({
    id: Id,
    provider: BillingProvider,
    /** Mã đơn bên cổng thanh toán, kể cả khi không phải Polar. */
    polarOrderId: z.string(),
    kind: CheckoutKind.nullable(),
    billingReason: z.string(),
    status: z.string(),
    fulfillment: FulfillmentStatus,
    user: User.nullable(),
    currency: z.string(),
    subtotalCents: Cents,
    discountCents: Cents,
    netCents: Cents,
    taxCents: Cents,
    totalCents: Cents,
    refundedCents: Cents,
    /** null: cổng chưa báo phí. Không được hiểu là 0. */
    feeCents: Cents.nullable(),
    estimatedFeeCents: Cents,
    units: Count.nullable(),
    credits: Credits,
    offerVersion: z.int().nullable(),
    periodStart: Timestamp.nullable(),
    periodEnd: Timestamp.nullable(),
    paidAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: "BillingOrder" });
export type BillingOrder = z.infer<typeof BillingOrder>;

export const BillingOrderPage = z.object({ items: z.array(BillingOrder), next: z.string().nullable() }).meta({ id: "BillingOrderPage" });
export type BillingOrderPage = z.infer<typeof BillingOrderPage>;

export const BillingOrderQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  userId: z.string().max(100).optional(),
  email: z.email().optional(),
  provider: BillingProvider.optional(),
  kind: CheckoutKind.optional(),
  fulfillment: FulfillmentStatus.optional(),
  from: Timestamp.optional(),
  to: Timestamp.optional(),
});
export type BillingOrderQuery = z.infer<typeof BillingOrderQuery>;

export const BillingAdjustment = z
  .object({
    id: Id,
    kind: z.enum(["refund", "dispute"]),
    polarId: z.string(),
    status: z.string(),
    reason: z.string().nullable(),
    amountCents: Cents,
    taxCents: Cents,
    /** Polar không báo phí tranh chấp qua API nên nhân sự nhập theo bảng kê; cổng có báo thì tự điền. */
    feeCents: Cents.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: "BillingAdjustment" });
export type BillingAdjustment = z.infer<typeof BillingAdjustment>;

export const PaidLot = z.object({
  amount: Credits,
  remaining: Credits,
  held: Credits,
  spent: Credits,
  reversed: Credits,
  expired: Credits,
});
export type PaidLot = z.infer<typeof PaidLot>;

export const BillingIssue = z
  .object({
    id: Id,
    kind: z.string(),
    status: z.enum(["open", "resolved"]),
    orderId: Id.nullable(),
    polarId: z.string().nullable(),
    message: z.string(),
    resolution: z.string().nullable(),
    resolvedBy: z.string().nullable(),
    resolvedAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: "BillingIssue" });
export type BillingIssue = z.infer<typeof BillingIssue>;

export const BillingOrderDetail = BillingOrder.extend({
  adjustments: z.array(BillingAdjustment),
  reversedCredits: Credits,
  /** Phần credit phải thu hồi theo tiền đã hoàn nhưng khách đã dùng hoặc đang giữ. */
  unrecoveredCredits: Credits,
  fees: z.array(z.object({ feeCents: Cents, observedAt: Timestamp })),
  issues: z.array(BillingIssue),
  lot: PaidLot.nullable(),
}).meta({ id: "BillingOrderDetail" });
export type BillingOrderDetail = z.infer<typeof BillingOrderDetail>;

/** `dismiss`: chấp nhận hiện trạng. `retry`: chạy lại sau khi đã sửa nguyên nhân. */
export const ResolveIssue = z.strictObject({ action: z.enum(["dismiss", "retry"]), reason: Reason });
export type ResolveIssue = z.infer<typeof ResolveIssue>;

export const SetDisputeFee = z.strictObject({ feeCents: Cents.max(1_000_000), reason: Reason });
export type SetDisputeFee = z.infer<typeof SetDisputeFee>;

export const BillingSubscription = z
  .object({
    id: Id,
    provider: BillingProvider,
    polarSubscriptionId: z.string(),
    user: User.nullable(),
    status: z.string(),
    cancelAtPeriodEnd: z.boolean(),
    periodStart: Timestamp,
    periodEnd: Timestamp,
    endedAt: Timestamp.nullable(),
    offerVersion: z.int().nullable(),
  })
  .meta({ id: "BillingSubscription" });
export type BillingSubscription = z.infer<typeof BillingSubscription>;

/** Không có nội dung sự kiện: phần đó chứa địa chỉ và email của khách. */
export const BillingEvent = z
  .object({
    id: Id,
    provider: BillingProvider,
    source: z.enum(["webhook", "reconcile"]),
    type: z.string(),
    status: z.enum(["pending", "processed", "ignored", "failed"]),
    attempts: Count,
    error: z.string().nullable(),
    polarId: z.string().nullable(),
    receivedAt: Timestamp,
    processedAt: Timestamp.nullable(),
  })
  .meta({ id: "BillingEvent" });
export type BillingEvent = z.infer<typeof BillingEvent>;

export const ReconcileResult = z
  .object({ scanned: Count, changed: Count, processed: Count, done: z.boolean() })
  .meta({ id: "ReconcileResult" });
export type ReconcileResult = z.infer<typeof ReconcileResult>;

export const SalesQuery = z
  .object({ from: Timestamp, to: Timestamp })
  .refine(({ from, to }) => from < to, { path: ["to"], message: "Mốc kết thúc phải sau mốc bắt đầu" });
export type SalesQuery = z.infer<typeof SalesQuery>;

export const SalesRow = z.object({
  kind: CheckoutKind,
  currency: z.string(),
  orders: Count,
  firstOrders: Count,
  renewals: Count,
  netCents: Cents,
  taxCents: Cents,
  /** Tiền đã hoàn của chính các đơn này, kể cả khi hoàn sau khoảng thời gian đang xem. */
  refundedCents: Cents,
  /** Tổng phí cổng đã báo; số đơn còn thiếu nằm ở `ordersMissingFee`. */
  knownFeeCents: Cents,
  estimatedFeeCents: Cents,
  ordersMissingFee: Count,
  credits: Credits,
});
export type SalesRow = z.infer<typeof SalesRow>;
/** Tiền bán theo ngày thu. Không cộng với lãi phân bổ theo lượt dùng. */
export const SalesReport = z
  .object({
    from: Timestamp,
    to: Timestamp,
    rows: z.array(SalesRow),
    customers: Count,
    disputedCents: Cents,
    disputeFeeCents: Cents,
    disputesMissingFee: Count,
    checkouts: z.array(z.object({ kind: CheckoutKind, started: Count, users: Count, paidUsers: Count })),
  })
  .meta({ id: "SalesReport" });
export type SalesReport = z.infer<typeof SalesReport>;
