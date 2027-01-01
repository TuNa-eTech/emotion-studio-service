import type { BillingEnvironment, BillingProvider, CheckoutKind, FulfillmentStatus, OfferStatus, OfferValues } from "@app-hub/contracts";
import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { user } from "./auth.ts";
import { createdAt, id, timestamp, updatedAt } from "./columns.ts";
import { apps } from "./hub.ts";

/*
 * Các cột tên `polar…` giữ mã và mốc của cổng thanh toán nào cũng được; tên cũ giữ nguyên vì bản API cũ vẫn
 * chạy trong lúc migrate. Cột `provider` cho biết đó là cổng nào. Mã của các cổng có tiền tố khác nhau nên
 * không trùng, và mỗi mã chỉ duy nhất trong một môi trường. `polarModifiedAt` là chuỗi ISO tới micro giây,
 * so sánh được theo thứ tự chữ. Sự kiện mang mốc cũ hơn không được ghi đè. Không cascade ở bảng tiền: xóa người dùng không được làm mất đơn.
 */
const appId = () =>
  text()
    .notNull()
    .references(() => apps.id);
const environment = () => text().$type<BillingEnvironment>().notNull();
const provider = () => text().$type<BillingProvider>().notNull().default("polar");

/** Công tắc mở bán của từng app. Không có dòng nghĩa là đang tắt. */
export const billingSettings = sqliteTable(
  "billing_settings",
  {
    appId: appId(),
    environment: environment(),
    salesEnabled: integer({ mode: "boolean" }).notNull().default(false),
    /** Cổng dùng cho phiên mua mới. Đổi cổng không đụng tới đơn và thuê bao cũ. */
    activeProvider: provider(),
    updatedBy: text().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.appId, table.environment] })],
);

/** Bảng giá có phiên bản. Bản đã công bố không sửa được; đơn và thuê bao giữ đúng bản lúc mua. */
export const billingOffers = sqliteTable(
  "billing_offers",
  {
    id: id(),
    appId: appId(),
    environment: environment(),
    version: integer().notNull(),
    status: text().$type<OfferStatus>().notNull().default("draft"),
    /** Tăng sau mỗi lần sửa, để hai người sửa cùng lúc thì người sau bị báo xung đột. */
    revision: integer().notNull().default(1),
    organizationId: text().notNull(),
    values: text({ mode: "json" }).$type<OfferValues>().notNull(),
    updatedBy: text().notNull(),
    reason: text().notNull(),
    publishedBy: text(),
    publishedAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("billing_offers_version_idx").on(table.appId, table.environment, table.version),
    uniqueIndex("billing_offers_published_idx").on(table.appId, table.environment).where(sql`status = 'published'`),
  ],
);

/** Khóa đã mã hóa bằng AI_MASTER_KEY. Bản mã gắn với đúng cổng, tài khoản và loại khóa, không chép sang chỗ khác được. */
export interface SealedSecret {
  id: string;
  iv: string;
  ciphertext: string;
}

/** Kết nối tới cổng nhập khóa trong CMS. Dùng chung cho mọi app của môi trường, giống tài khoản bán hàng. */
export const billingConnections = sqliteTable(
  "billing_connections",
  {
    environment: environment(),
    provider: text().$type<BillingProvider>().notNull(),
    accountId: text().notNull(),
    apiKey: text({ mode: "json" }).$type<SealedSecret>().notNull(),
    fingerprint: text().notNull(),
    webhookId: text(),
    webhookSecret: text({ mode: "json" }).$type<SealedSecret>(),
    revision: integer().notNull().default(1),
    changedBy: text().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.environment, table.provider] })],
);

/** Sản phẩm của một bản giá ở cổng ngoài Polar. Sửa được sau khi công bố vì không đổi giá hay credit. */
export const billingOfferProducts = sqliteTable(
  "billing_offer_products",
  {
    offerId: text()
      .notNull()
      .references(() => billingOffers.id),
    provider: text().$type<BillingProvider>().notNull(),
    accountId: text().notNull(),
    proProductId: text().notNull(),
    topUpProductId: text().notNull(),
    feeEstimateBps: integer().notNull(),
    feeEstimateFixedCents: integer().notNull(),
    checkedAt: timestamp(),
    changedBy: text().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.offerId, table.provider] })],
);

/** Phiên mua. Giá và tỷ lệ được chép vào đây lúc tạo, nên đổi giá sau đó không ảnh hưởng phiên này. */
export const billingCheckouts = sqliteTable(
  "billing_checkouts",
  {
    id: id(),
    appId: appId(),
    environment: environment(),
    provider: provider(),
    organizationId: text().notNull(),
    userId: text()
      .notNull()
      .references(() => user.id),
    requestKey: text().notNull(),
    kind: text().$type<CheckoutKind>().notNull(),
    offerId: text()
      .notNull()
      .references(() => billingOffers.id),
    productId: text().notNull(),
    /** Số USD khách yêu cầu; null với Pro hoặc khi để khách chọn trên trang thanh toán. */
    units: integer(),
    minUnits: integer(),
    maxUnits: integer(),
    /** Giá Pro, hoặc giá một đơn vị nạp. */
    unitPriceCents: integer().notNull(),
    /** Credit của Pro, hoặc credit cho một đơn vị nạp. */
    unitCredits: integer().notNull(),
    status: text()
      .$type<"creating" | "open" | "processing" | "expired" | "failed" | "closed">()
      .notNull()
      .default("creating"),
    polarCheckoutId: text(),
    url: text(),
    polarModifiedAt: text(),
    expiresAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("billing_checkouts_request_idx").on(table.appId, table.environment, table.userId, table.requestKey),
    uniqueIndex("billing_checkouts_polar_idx").on(table.environment, table.polarCheckoutId),
    // Mỗi người chỉ có một phiên mua Pro đang mở, để không trả tiền cho hai thuê bao song song.
    uniqueIndex("billing_checkouts_open_pro_idx")
      .on(table.appId, table.environment, table.userId)
      .where(sql`kind = 'pro' AND status IN ('creating', 'open', 'processing')`),
    index("billing_checkouts_created_idx").on(table.appId, table.environment, table.createdAt),
  ],
);

/** Hộp thư. `body` là nguyên văn nội dung đã ký, lưu trước khi trả lời cổng rồi mới xử lý. */
export const billingEvents = sqliteTable(
  "billing_events",
  {
    id: id(),
    environment: environment(),
    provider: provider(),
    organizationId: text().notNull(),
    /** Chỉ gán khi đối chiếu được với phiên mua hoặc đơn của chính ứng dụng. */
    appId: text().references(() => apps.id),
    /** `webhook-id` của cổng, hoặc mã tự tính khi đối soát. Gửi lại thì trùng mã này. */
    key: text().notNull(),
    source: text().$type<"webhook" | "reconcile">().notNull(),
    type: text().notNull(),
    polarId: text(),
    body: text().notNull(),
    signature: text(),
    signedAt: integer(),
    status: text().$type<"pending" | "processed" | "ignored" | "failed">().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp().notNull(),
    lockedUntil: timestamp(),
    error: text(),
    receivedAt: createdAt(),
    processedAt: timestamp(),
  },
  (table) => [
    uniqueIndex("billing_events_key_idx").on(table.environment, table.key),
    index("billing_events_due_idx").on(table.status, table.nextAttemptAt),
    index("billing_events_app_idx").on(table.appId, table.environment, table.receivedAt),
    index("billing_events_polar_idx").on(table.environment, table.polarId),
  ],
);

/** Bản chép của đơn bên cổng thanh toán cùng trạng thái cấp quyền của mình. Tiền là cent. */
export const billingOrders = sqliteTable(
  "billing_orders",
  {
    id: id(),
    environment: environment(),
    provider: provider(),
    organizationId: text().notNull(),
    polarOrderId: text().notNull(),
    polarModifiedAt: text().notNull(),
    /** null khi chưa xác định được đơn này của app hay người nào. */
    appId: text().references(() => apps.id),
    userId: text().references(() => user.id),
    checkoutId: text().references(() => billingCheckouts.id),
    offerId: text().references(() => billingOffers.id),
    kind: text().$type<CheckoutKind>(),
    polarSubscriptionId: text(),
    polarCustomerId: text().notNull(),
    productId: text(),
    billingReason: text().notNull(),
    status: text().notNull(),
    paid: integer({ mode: "boolean" }).notNull(),
    currency: text().notNull(),
    units: integer(),
    subtotalCents: integer().notNull(),
    discountCents: integer().notNull(),
    netCents: integer().notNull(),
    taxCents: integer().notNull(),
    totalCents: integer().notNull(),
    refundedCents: integer().notNull(),
    refundedTaxCents: integer().notNull(),
    /** null khi cổng chưa báo phí. Phí thường về vài giây sau khi thu tiền, có khi muộn hơn. */
    feeCents: integer(),
    fulfillment: text().$type<FulfillmentStatus>().notNull().default("waiting"),
    credits: integer().notNull().default(0),
    /** Credit phải thu hồi, tính từ tiền đã hoàn; và phần đã thu hồi được từ đúng lô của đơn. */
    reversalTarget: integer().notNull().default(0),
    reversedCredits: integer().notNull().default(0),
    lotFrozen: integer({ mode: "boolean" }).notNull().default(false),
    periodStart: timestamp(),
    periodEnd: timestamp(),
    polarCreatedAt: timestamp().notNull(),
    paidAt: timestamp(),
    grantedAt: timestamp(),
    checkedAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("billing_orders_polar_idx").on(table.environment, table.polarOrderId),
    index("billing_orders_app_idx").on(table.appId, table.environment, table.polarCreatedAt),
    index("billing_orders_user_idx").on(table.userId, table.polarCreatedAt),
    index("billing_orders_subscription_idx").on(table.environment, table.polarSubscriptionId),
    check("billing_orders_reversed_check", sql`${table.reversedCredits} >= 0 AND ${table.reversedCredits} <= ${table.credits}`),
  ],
);

export const billingSubscriptions = sqliteTable(
  "billing_subscriptions",
  {
    id: id(),
    environment: environment(),
    provider: provider(),
    organizationId: text().notNull(),
    polarSubscriptionId: text().notNull(),
    polarModifiedAt: text().notNull(),
    polarCustomerId: text().notNull(),
    appId: appId(),
    userId: text()
      .notNull()
      .references(() => user.id),
    checkoutId: text()
      .notNull()
      .references(() => billingCheckouts.id),
    /** Bản giá lúc đăng ký. Gia hạn dùng tiếp bản này kể cả khi đã công bố giá mới. */
    offerId: text()
      .notNull()
      .references(() => billingOffers.id),
    status: text().notNull(),
    cancelAtPeriodEnd: integer({ mode: "boolean" }).notNull(),
    periodStart: timestamp().notNull(),
    periodEnd: timestamp().notNull(),
    endedAt: timestamp(),
    checkedAt: timestamp(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("billing_subscriptions_polar_idx").on(table.environment, table.polarSubscriptionId),
    index("billing_subscriptions_user_idx").on(table.appId, table.userId),
  ],
);

/** Kỳ Pro đã trả tiền. Hai đơn khác nhau không thể cùng cấp một kỳ của một thuê bao. */
export const billingPeriods = sqliteTable(
  "billing_periods",
  {
    id: id(),
    environment: environment(),
    polarSubscriptionId: text().notNull(),
    orderId: text()
      .notNull()
      .unique()
      .references(() => billingOrders.id),
    startsAt: timestamp().notNull(),
    endsAt: timestamp().notNull(),
    /** Đã chấm dứt sớm vì thuê bao bị ngừng ngay. */
    endedAt: timestamp(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("billing_periods_start_idx").on(table.environment, table.polarSubscriptionId, table.startsAt)],
);

/** Hoàn tiền và tranh chấp, theo mã của cổng. Độc lập với việc hoàn credit của job AI. */
export const billingAdjustments = sqliteTable(
  "billing_adjustments",
  {
    id: id(),
    environment: environment(),
    kind: text().$type<"refund" | "dispute">().notNull(),
    polarId: text().notNull(),
    polarModifiedAt: text().notNull(),
    orderId: text()
      .notNull()
      .references(() => billingOrders.id),
    /** Tranh chấp đã sinh ra lần hoàn này, để không trừ hai lần cho cùng một khoản tiền. */
    polarDisputeId: text(),
    status: text().notNull(),
    reason: text(),
    amountCents: integer().notNull(),
    taxCents: integer().notNull(),
    feeCents: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("billing_adjustments_polar_idx").on(table.environment, table.kind, table.polarId),
    index("billing_adjustments_order_idx").on(table.orderId),
  ],
);

/** Mỗi lần cổng đổi số phí của một đơn. Số mới nhất nằm ở `billing_orders.fee_cents`. */
export const billingFeeRevisions = sqliteTable(
  "billing_fee_revisions",
  {
    orderId: text()
      .notNull()
      .references(() => billingOrders.id),
    polarModifiedAt: text().notNull(),
    feeCents: integer().notNull(),
    observedAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.orderId, table.polarModifiedAt] })],
);

/** Việc cần nhân sự xem. `key` duy nhất nên một nguyên nhân chỉ báo một lần. */
export const billingIssues = sqliteTable(
  "billing_issues",
  {
    id: id(),
    environment: environment(),
    key: text().notNull(),
    kind: text().notNull(),
    appId: text().references(() => apps.id),
    orderId: text().references(() => billingOrders.id),
    eventId: text().references(() => billingEvents.id),
    polarId: text(),
    message: text().notNull(),
    status: text().$type<"open" | "resolved">().notNull().default("open"),
    resolution: text(),
    resolvedBy: text(),
    resolvedAt: timestamp(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("billing_issues_key_idx").on(table.environment, table.key),
    index("billing_issues_status_idx").on(table.status, table.createdAt),
  ],
);

/** Mốc đọc tiếp của việc đối soát định kỳ. */
export const billingSync = sqliteTable(
  "billing_sync",
  {
    environment: environment(),
    /** Cron đọc toàn tài khoản. Đối soát thủ công có mốc riêng của từng ứng dụng. Cổng ngoài Polar có tên cổng ở đầu. */
    scope: text().notNull().default(""),
    resource: text().$type<"orders" | "subscriptions" | "refunds" | "disputes">().notNull(),
    /** Mọi mục tạo trước mốc này đã được đọc. */
    syncedUntil: timestamp(),
    /** Lượt quét đang dở: trang kế tiếp và lúc bắt đầu lượt. */
    page: integer().notNull().default(1),
    startedAt: timestamp(),
    lockedUntil: timestamp(),
    finishedAt: timestamp(),
  },
  (table) => [primaryKey({ columns: [table.environment, table.scope, table.resource] })],
);

/** Ai đã đổi gì ở phần thanh toán. Chỉ thêm dòng. */
export const billingAudit = sqliteTable(
  "billing_audit",
  {
    id: id(),
    appId: text().references(() => apps.id),
    environment: environment(),
    actor: text().notNull(),
    action: text().notNull(),
    targetId: text(),
    reason: text().notNull(),
    detail: text({ mode: "json" }).$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (table) => [index("billing_audit_app_idx").on(table.appId, table.createdAt)],
);
