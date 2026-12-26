import { audienceGuard } from "../studio-audience.ts";
import type { BillingOffer, BillingOffers, CreateOffer, OfferCheck, OfferValues, PublishOffer, SetSales, UpdateOffer } from "@app-hub/contracts";
import { PolarClientError } from "@polar-sh/sdk";
import { and, desc, eq, exists, max, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingAudit, billingOffers, billingSettings } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { guard, stale as staleBatch } from "../ledger.ts";
import { ledgerReady } from "./ledger.ts";
import { type PolarClient, type PolarConfig, polarClient, polarConfig, type Scope } from "./polar.ts";

/** Giá trị ban đầu đã chốt cho sản phẩm. Chỉ dùng để tạo bản nháp đầu tiên, không bao giờ đè lên bản đã sửa. */
export const DEFAULT_OFFER: OfferValues = {
  proProductId: null,
  proPriceCents: 999,
  proCredits: 2_800_000,
  topUpProductId: null,
  creditsPerUsd: 200_000,
  minTopUpUsd: 5,
  maxTopUpUsd: 1000,
  feeEstimateBps: 650,
  feeEstimateFixedCents: 50,
};
/** Giá một đơn vị nạp trên Polar: đúng 1 USD. */
export const UNIT_CENTS = 100;

type OfferRow = typeof billingOffers.$inferSelect;

export const toOffer = (row: OfferRow): BillingOffer => ({
  id: row.id,
  version: row.version,
  status: row.status,
  revision: row.revision,
  environment: row.environment,
  unbound: row.organizationId === "",
  values: row.values,
  updatedBy: row.updatedBy,
  reason: row.reason,
  publishedBy: row.publishedBy,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

export function requireConfig(env: Env): PolarConfig {
  const config = polarConfig(env);
  if (!config) throw new AppError("service_paused", "Môi trường này chưa bật thanh toán");
  return config;
}

export const audit = (
  db: Db,
  { environment }: Pick<Scope, "environment">,
  entry: { appId: string | null; actor: string; action: string; targetId?: string; reason: string; detail?: Record<string, unknown> },
) => db.insert(billingAudit).values({ environment, ...entry });

const ofApp = ({ environment }: Pick<Scope, "environment">, appId: string) =>
  and(eq(billingOffers.appId, appId), eq(billingOffers.environment, environment));

export const publishedOffer = (db: Db, scope: Pick<Scope, "environment">, appId: string): Promise<OfferRow | undefined> =>
  db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), eq(billingOffers.status, "published")))
    .get();

/** Mọi điều kiện để bán. Thiếu một điều kiện là đóng. */
export async function salesState(env: Env, db: Db, appId: string) {
  const config = polarConfig(env);
  const [offer, settings] = config
    ? await Promise.all([
        publishedOffer(db, config, appId),
        db
          .select()
          .from(billingSettings)
          .where(and(eq(billingSettings.appId, appId), eq(billingSettings.environment, config.environment)))
          .get(),
      ])
    : [undefined, undefined];
  const salesEnabled = settings?.salesEnabled ?? false;
  const selling =
    !!config?.accessToken &&
    !!config.webhookSecret &&
    ledgerReady() &&
    salesEnabled &&
    offer?.organizationId === config.organizationId;
  return { config, offer, salesEnabled, selling };
}

export async function getOffers(env: Env, db: Db, appId: string, userId: string): Promise<BillingOffers> {
  const { offer, selling } = await salesState(env, db, appId);
  const { proPriceCents, proCredits, minTopUpUsd, maxTopUpUsd, creditsPerUsd } = offer?.values ?? DEFAULT_OFFER;
  const enabled = selling && !!(await audienceGuard(db, appId, userId));
  return { enabled, currency: "usd", proPriceCents, proCredits, minTopUpUsd, maxTopUpUsd, creditsPerUsd };
}

// Mã rỗng không thể là tổ chức của polarConfig. Không đổi chủ bản cũ khi kết nối.
function draftScope(env: Env): Scope {
  const config = polarConfig(env);
  const environment = env.POLAR_ENVIRONMENT;
  if ((environment === "production") !== (env.ENVIRONMENT === "production")) {
    throw new AppError("service_paused", "Sai môi trường thanh toán");
  }
  return { environment, organizationId: config?.accessToken ? config.organizationId : "" };
}

function validateDraft(scope: Scope, values: OfferValues) {
  if (!scope.organizationId && (values.proProductId || values.topUpProductId)) {
    throw new AppError("invalid_state", "Cần kết nối Polar trước khi chọn sản phẩm");
  }
}

async function nextVersion(db: Db, scope: Scope, appId: string) {
  // Chỉ số phiên bản dùng chung cho cả ứng dụng và môi trường, kể cả khi thay tổ chức.
  const last = await db.select({ version: max(billingOffers.version) }).from(billingOffers).where(ofApp(scope, appId)).get();
  return (last?.version ?? 0) + 1;
}

export async function listOffers(env: Env, db: Db, appId: string): Promise<BillingOffer[]> {
  const scope = draftScope(env);
  const unbound = and(eq(billingOffers.organizationId, ""), eq(billingOffers.status, "draft"));
  const rows = await db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), scope.organizationId ? or(unbound, eq(billingOffers.organizationId, scope.organizationId)) : unbound))
    .orderBy(desc(billingOffers.version))
    .limit(100);
  return rows.map(toOffer);
}

async function requireOffer(db: Db, scope: Scope, appId: string, id: string): Promise<OfferRow> {
  const row = await db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), eq(billingOffers.id, id)))
    .get();
  if (!row) throw notFound("bảng giá");
  return row;
}

async function insertDraft(db: Db, scope: Scope, appId: string, version: number, input: CreateOffer, actor: string) {
  validateDraft(scope, input.values);
  const row = { id: crypto.randomUUID(), appId, ...scope, version, values: input.values, updatedBy: actor, reason: input.reason };
  await db.batch([
    db.insert(billingOffers).values({ ...row, environment: scope.environment, organizationId: scope.organizationId }),
    audit(db, scope, {
      appId, actor, action: "offer.create", targetId: row.id, reason: input.reason,
      detail: { ...input.values, organizationId: scope.organizationId || null, revision: 1 },
    }),
  ]);
  return toOffer(await requireOffer(db, scope, appId, row.id));
}

export async function createOffer(env: Env, db: Db, appId: string, input: CreateOffer, actor: string): Promise<BillingOffer> {
  const scope = draftScope(env);
  try {
    return await insertDraft(db, scope, appId, await nextVersion(db, scope, appId), input, actor);
  } catch (error) {
    if (isUniqueViolation(error)) throw new AppError("conflict", "Người khác vừa tạo bản giá mới. Tải lại rồi thử lại.");
    throw error;
  }
}

/** Tạo bản nháp mặc định nếu app chưa có bản nào. Gọi lại nhiều lần cũng không đổi gì thêm. */
export async function initOffers(env: Env, db: Db, appId: string, actor: string): Promise<BillingOffer[]> {
  const scope = draftScope(env);
  const version = await nextVersion(db, scope, appId);
  const existing = await listOffers(env, db, appId);
  if (existing.length > 0) return existing;
  try {
    await insertDraft(db, scope, appId, version, { values: DEFAULT_OFFER, reason: "Khởi tạo mặc định" }, actor);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  return listOffers(env, db, appId);
}

const stale = () => new AppError("conflict", "Bản giá đã được người khác sửa hoặc công bố. Tải lại rồi thử lại.");

export async function updateOffer(env: Env, db: Db, appId: string, id: string, input: UpdateOffer, actor: string): Promise<BillingOffer> {
  const scope = draftScope(env);
  const current = await requireOffer(db, scope, appId, id);
  if (current.organizationId !== scope.organizationId) throw notFound("bảng giá");
  validateDraft(scope, input.values);
  const revision = input.revision + 1;
  const update = db
    .update(billingOffers)
    .set({ values: input.values, reason: input.reason, updatedBy: actor, revision, updatedAt: new Date() })
    .where(and(
      ofApp(scope, appId),
      eq(billingOffers.organizationId, scope.organizationId),
      eq(billingOffers.id, id),
      eq(billingOffers.status, "draft"),
      eq(billingOffers.revision, input.revision),
    ))
    .returning();
  try {
    const [changed] = await db.batch([
      update,
      guard(db, sql`changes() = 1`),
      audit(db, scope, {
        appId, actor, action: "offer.update", targetId: id, reason: input.reason,
        detail: { ...input.values, organizationId: scope.organizationId || null, revision },
      }),
    ]);
    if (!changed[0]) throw stale();
    return toOffer(changed[0]);
  } catch (error) {
    if (staleBatch(error)) throw stale();
    throw error;
  }
}

type Problem = OfferCheck["problems"][number];
type Product = Awaited<ReturnType<PolarClient["products"]["get"]>>;

async function loadProduct(client: PolarClient, id: string | null, field: string, problems: Problem[]): Promise<Product | null> {
  if (!id) {
    problems.push({ field, message: "Chưa chọn sản phẩm Polar" });
    return null;
  }
  try {
    return await client.products.get(id);
  } catch (error) {
    // Không tìm thấy là lỗi cấu hình; lỗi mạng hay token thì phải ném ra, không được báo nhầm là sai sản phẩm.
    if (!(error instanceof PolarClientError) || ![404, 422].includes(error.statusCode)) throw error;
    problems.push({ field, message: "Polar không có sản phẩm này trong tổ chức đang dùng" });
    return null;
  }
}

function checkProduct(product: Product, organizationId: string, add: (message: string) => void) {
  if (product.organization_id !== organizationId) add("Sản phẩm thuộc tổ chức khác");
  if (product.is_archived) add("Sản phẩm đã lưu trữ");
  if (product.trial_interval) add("Sản phẩm có thời gian dùng thử của Polar");
  const prices = product.prices.filter((price) => !price.is_archived);
  if (prices.length !== 1) add(`Cần đúng một giá đang bán, hiện có ${prices.length}`);
  const price = prices[0];
  if (price && "price_currency" in price && price.price_currency !== "usd") add("Giá phải tính bằng USD");
  // Giá đã gồm thuế thì tiền thực thu thấp hơn giá niêm yết và đơn sẽ không khớp.
  if (price && "tax_behavior" in price && price.tax_behavior !== "exclusive") add("Thuế phải tính riêng ngoài giá (tax exclusive)");
  return price;
}

/** Đối chiếu một bản giá với Polar. Không sửa gì ở cả hai bên. */
export async function verifyValues(client: PolarClient, organizationId: string, values: OfferValues): Promise<Problem[]> {
  const problems: Problem[] = [];
  const at = (field: string) => (message: string) => void problems.push({ field, message });

  const pro = await loadProduct(client, values.proProductId, "proProductId", problems);
  if (pro) {
    const add = at("proProductId");
    if (pro.recurring_interval !== "month" || pro.recurring_interval_count !== 1) add("Pro phải là thuê bao mỗi tháng một lần");
    const price = checkProduct(pro, organizationId, add);
    if (price && price.amount_type !== "fixed") add("Pro phải có giá cố định");
    if (price?.amount_type === "fixed" && price.price_amount !== values.proPriceCents) {
      at("proPriceCents")(`Polar đang bán ${price.price_amount} cent, cấu hình là ${values.proPriceCents} cent`);
    }
  }

  const topUp = await loadProduct(client, values.topUpProductId, "topUpProductId", problems);
  if (topUp) {
    const add = at("topUpProductId");
    if (topUp.recurring_interval) add("Nạp thêm phải là sản phẩm mua một lần");
    const price = checkProduct(topUp, organizationId, add);
    if (price && price.amount_type !== "unit_based") add("Nạp thêm phải tính giá theo số lượng");
    if (price?.amount_type === "unit_based") {
      const { tiers } = price.tiers;
      if (tiers.some((tier) => Number(tier.unit_amount) !== UNIT_CENTS)) add("Mỗi đơn vị phải có giá đúng 1 USD ở mọi mức");
      const bound = tiers.at(-1)?.bound ?? null;
      if (bound !== null && bound < values.maxTopUpUsd) at("maxTopUpUsd")(`Polar chỉ cho mua tối đa ${bound} đơn vị`);
      if ((price.minimum_units ?? 1) > values.minTopUpUsd) at("minTopUpUsd")(`Polar yêu cầu tối thiểu ${price.minimum_units} đơn vị`);
    }
  }
  return problems;
}

export async function checkOffer(env: Env, db: Db, appId: string, id: string): Promise<OfferCheck> {
  const config = requireConfig(env);
  const client = polarClient(config);
  const row = await requireOffer(db, config, appId, id);
  if (!client) throw new AppError("service_paused", "Chưa có token để đối chiếu với Polar");
  if (!row.organizationId) throw new AppError("invalid_state", "Hãy sao chép bản nháp và chọn sản phẩm Polar");
  if (row.organizationId !== config.organizationId) throw notFound("bảng giá");
  const problems = await verifyValues(client, config.organizationId, row.values);
  return { ok: problems.length === 0, checkedAt: new Date().toISOString(), problems };
}

/** Công bố một bản nháp, hoặc quay về một bản đã ngừng. Đối chiếu lại với Polar ngay trước khi đổi. */
export async function publishOffer(env: Env, db: Db, appId: string, id: string, input: PublishOffer, actor: string): Promise<BillingOffer> {
  const scope = requireConfig(env);
  const row = await requireOffer(db, scope, appId, id);
  if (!row.organizationId) throw new AppError("invalid_state", "Hãy sao chép bản nháp và chọn sản phẩm Polar");
  if (row.organizationId !== scope.organizationId) throw notFound("bảng giá");
  if (row.revision !== input.revision) throw stale();
  if (row.status === "published") return toOffer(row);
  const check = await checkOffer(env, db, appId, id);
  if (!check.ok) {
    throw new AppError("invalid_state", `Chưa khớp với Polar: ${check.problems.map(({ message }) => message).join("; ")}`);
  }
  const ready = and(eq(billingOffers.id, id), eq(billingOffers.revision, input.revision), eq(billingOffers.status, row.status));
  const now = new Date();
  await db.batch([
    // Chỉ gỡ bản đang bán khi bản mới chắc chắn lên được, để không có lúc nào trống giá.
    db
      .update(billingOffers)
      .set({ status: "retired", updatedAt: now })
      .where(
        and(
          ofApp(scope, appId),
          eq(billingOffers.status, "published"),
          ne(billingOffers.id, id),
          exists(
            db
              .select({ one: sql`1` })
              .from(sql`${billingOffers} AS target`)
              .where(sql`target.id = ${id} AND target.revision = ${input.revision} AND target.status = ${row.status}`),
          ),
        ),
      ),
    db
      .update(billingOffers)
      .set({ status: "published", publishedBy: actor, publishedAt: now, revision: input.revision + 1, updatedAt: now })
      .where(ready),
  ]);
  const published = await requireOffer(db, scope, appId, id);
  if (published.status !== "published" || published.publishedBy !== actor) throw stale();
  await audit(db, scope, { appId, actor, action: "offer.publish", targetId: id, reason: input.reason, detail: { version: row.version } });
  return toOffer(published);
}

/** Công tắc mở bán. Tắt chỉ chặn phiên mua mới: đơn đã thu, webhook và đối soát vẫn chạy. */
export async function setSales(env: Env, db: Db, appId: string, input: SetSales, actor: string): Promise<void> {
  const config = requireConfig(env);
  if (input.enabled) {
    if (!config.accessToken || !config.webhookSecret) throw new AppError("invalid_state", "Chưa đặt token hoặc khóa webhook của Polar");
    if (!ledgerReady()) throw new AppError("invalid_state", "Chưa nối ví credit với thanh toán");
    if ((await publishedOffer(db, config, appId))?.organizationId !== config.organizationId) throw new AppError("invalid_state", "Chưa công bố bảng giá");
  }
  const { environment } = config;
  const values = { appId, environment, salesEnabled: input.enabled, updatedBy: actor, updatedAt: new Date() };
  await db.batch([
    db
      .insert(billingSettings)
      .values(values)
      .onConflictDoUpdate({ target: [billingSettings.appId, billingSettings.environment], set: values }),
    audit(db, config, { appId, actor, action: input.enabled ? "sales.open" : "sales.close", reason: input.reason }),
  ]);
}
