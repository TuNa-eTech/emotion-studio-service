import {
  type BillingEnvironment,
  type BillingOffer,
  type BillingOffers,
  type BillingPlans,
  type BillingProvider,
  billingProviderNames,
  type CreateOffer,
  type OfferCheck,
  type OfferValues,
  type PublishOffer,
  type SetActiveProvider,
  type SetOfferLink,
  type SetSales,
  type UpdateOffer,
} from "@app-hub/contracts";
import { and, desc, eq, exists, inArray, max, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingAudit, billingOfferProducts, billingOffers, billingOrders, billingSettings } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { guard, stale as staleBatch } from "../ledger.ts";
import { audienceGuard, openToAll } from "../studio-audience.ts";
import { ledgerReady } from "./ledger.ts";
import { describeError } from "./providers/errors.ts";
import { polarConfig } from "./providers/polar/config.ts";
import { billingEnvironment, loadGateway } from "./providers/registry.ts";
import type { Gateway, ProductIds, Scope } from "./providers/types.ts";
import { inEnvironment } from "./scope.ts";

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
/** Phí dự kiến của từng cổng khi chưa nhập số riêng: 4% + 40 cent, cộng phụ phí thẻ quốc tế và thuê bao. */
export const DEFAULT_FEE = { feeEstimateBps: 600, feeEstimateFixedCents: 40 };

type OfferRow = typeof billingOffers.$inferSelect;
type LinkRow = typeof billingOfferProducts.$inferSelect;
type Environment = { environment: BillingEnvironment };

const linksOf = (db: Db, ids: string[]): Promise<LinkRow[]> =>
  ids.length ? db.select().from(billingOfferProducts).where(inArray(billingOfferProducts.offerId, ids)) : Promise.resolve([]);

export const withLinks = async (db: Db, row: OfferRow) => toOffer(row, await linksOf(db, [row.id]));

const toOffer = (row: OfferRow, links: LinkRow[]): BillingOffer => ({
  id: row.id,
  version: row.version,
  status: row.status,
  revision: row.revision,
  environment: row.environment,
  unbound: row.organizationId === "",
  values: row.values,
  links: links
    .filter(({ offerId }) => offerId === row.id)
    .map(({ provider, proProductId, topUpProductId, feeEstimateBps, feeEstimateFixedCents, checkedAt }) => ({
      provider,
      proProductId,
      topUpProductId,
      feeEstimateBps,
      feeEstimateFixedCents,
      checkedAt: checkedAt?.toISOString() ?? null,
    })),
  updatedBy: row.updatedBy,
  reason: row.reason,
  publishedBy: row.publishedBy,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

export const audit = (
  db: Db,
  { environment }: Environment,
  entry: { appId: string | null; actor: string; action: string; targetId?: string; reason: string; detail?: Record<string, unknown> },
) => db.insert(billingAudit).values({ environment, ...entry });

const ofApp = ({ environment }: Environment, appId: string) =>
  and(eq(billingOffers.appId, appId), eq(billingOffers.environment, environment));

export const publishedOffer = (db: Db, scope: Environment, appId: string): Promise<OfferRow | undefined> =>
  db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), eq(billingOffers.status, "published")))
    .get();

const settingsOf = (db: Db, environment: BillingEnvironment, appId: string) =>
  db
    .select()
    .from(billingSettings)
    .where(and(eq(billingSettings.appId, appId), eq(billingSettings.environment, environment)))
    .get();

/** Sản phẩm của bản giá ở đúng tài khoản của cổng này, hoặc null khi bản giá chưa nối với cổng. */
export async function productsOf(db: Db, offer: OfferRow, { provider, organizationId }: Scope): Promise<ProductIds | null> {
  // Sản phẩm Polar nằm ngay trong bản giá từ trước khi có nhiều cổng.
  if (provider === "polar") return offer.organizationId === organizationId ? offer.values : null;
  const link = (await linksOf(db, [offer.id])).find((row) => row.provider === provider);
  return link?.accountId === organizationId ? link : null;
}

/** Mọi điều kiện để bán. Thiếu một điều kiện là đóng. */
export async function salesState(env: Env, db: Db, appId: string) {
  const environment = billingEnvironment(env);
  const [offer, settings] = await Promise.all([publishedOffer(db, { environment }, appId), settingsOf(db, environment, appId)]);
  const provider = settings?.activeProvider ?? "polar";
  const gateway = await loadGateway(env, db, provider);
  const products = offer && gateway ? await productsOf(db, offer, gateway) : null;
  const salesEnabled = settings?.salesEnabled ?? false;
  const selling = !!gateway?.canCall && gateway.canReceive && ledgerReady() && salesEnabled && products !== null;
  return { environment, provider, gateway, offer, products, salesEnabled, selling };
}

function price(offer: OfferRow | undefined, provider: BillingProvider) {
  const { proPriceCents, proCredits, minTopUpUsd, maxTopUpUsd, creditsPerUsd } = offer?.values ?? DEFAULT_OFFER;
  const providerName = billingProviderNames[provider];
  return { provider, providerName, currency: "usd" as const, proPriceCents, proCredits, minTopUpUsd, maxTopUpUsd, creditsPerUsd };
}

/** `providers` là những cổng app gọi tới mở được. Bản app cũ không mở được cổng mới thì chỉ thấy giá. */
export async function getOffers(
  env: Env,
  db: Db,
  appId: string,
  userId: string,
  providers: BillingProvider[],
): Promise<BillingOffers> {
  const { offer, provider, selling } = await salesState(env, db, appId);
  const enabled = selling && providers.includes(provider) && !!(await audienceGuard(db, appId, userId));
  return { enabled, ...price(offer, provider) };
}

export async function getPlans(env: Env, db: Db, appId: string): Promise<BillingPlans> {
  const { offer, provider, selling } = await salesState(env, db, appId);
  const [open, used] = await Promise.all([
    openToAll(db, appId),
    db
      .selectDistinct({ provider: billingOrders.provider })
      .from(billingOrders)
      .where(and(inEnvironment(env, billingOrders), eq(billingOrders.appId, appId), ne(billingOrders.provider, provider))),
  ]);
  return { onSale: selling && open, pastProviders: used.map((order) => order.provider), ...price(offer, provider) };
}

interface DraftScope extends Environment {
  organizationId: string;
}
// Mã rỗng không thể là tổ chức của polarConfig. Không đổi chủ bản cũ khi kết nối.
function draftScope(env: Env): DraftScope {
  const environment = billingEnvironment(env);
  if (env.POLAR_ENVIRONMENT !== environment) throw new AppError("service_paused", "Sai môi trường thanh toán");
  const config = polarConfig(env);
  return { environment, organizationId: config?.accessToken ? config.organizationId : "" };
}

function validateDraft(scope: DraftScope, values: OfferValues) {
  if (!scope.organizationId && (values.proProductId || values.topUpProductId)) {
    throw new AppError("invalid_state", "Cần kết nối Polar trước khi chọn sản phẩm Polar");
  }
}

async function nextVersion(db: Db, scope: DraftScope, appId: string) {
  // Chỉ số phiên bản dùng chung cho cả ứng dụng và môi trường, kể cả khi thay tổ chức.
  const last = await db.select({ version: max(billingOffers.version) }).from(billingOffers).where(ofApp(scope, appId)).get();
  return (last?.version ?? 0) + 1;
}

/** Bản chưa gắn tổ chức Polar, bản của tổ chức đang dùng, và bản đã nối với cổng khác. */
const visibleOffer = (db: Db, { organizationId }: DraftScope) =>
  or(
    inArray(billingOffers.organizationId, ["", organizationId]),
    exists(
      db
        .select({ one: sql`1` })
        .from(billingOfferProducts)
        .where(eq(billingOfferProducts.offerId, billingOffers.id)),
    ),
  );

export async function listOffers(env: Env, db: Db, appId: string): Promise<BillingOffer[]> {
  const scope = draftScope(env);
  const rows = await db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), visibleOffer(db, scope)))
    .orderBy(desc(billingOffers.version))
    .limit(100);
  const links = await db
    .select({ link: billingOfferProducts })
    .from(billingOfferProducts)
    .innerJoin(billingOffers, eq(billingOffers.id, billingOfferProducts.offerId))
    .where(ofApp(scope, appId));
  return rows.map((row) =>
    toOffer(
      row,
      links.map(({ link }) => link),
    ),
  );
}

async function requireOffer(db: Db, scope: DraftScope, appId: string, id: string): Promise<OfferRow> {
  const row = await db
    .select()
    .from(billingOffers)
    .where(and(ofApp(scope, appId), eq(billingOffers.id, id)))
    .get();
  if (!row) throw notFound("bảng giá");
  return row;
}

/** Sản phẩm của bản gần nhất, để bản nháp mới không phải chọn lại từ đầu. Chưa đối chiếu với giá mới. */
async function latestLinks(db: Db, scope: DraftScope, appId: string, offerId: string): Promise<LinkRow[]> {
  const latest = await db
    .select({ id: billingOffers.id })
    .from(billingOffers)
    .innerJoin(billingOfferProducts, eq(billingOfferProducts.offerId, billingOffers.id))
    .where(ofApp(scope, appId))
    .orderBy(desc(billingOffers.version))
    .limit(1)
    .get();
  return (latest ? await linksOf(db, [latest.id]) : []).map((link) => ({ ...link, offerId, checkedAt: null }));
}

async function insertDraft(db: Db, scope: DraftScope, appId: string, version: number, input: CreateOffer, actor: string) {
  validateDraft(scope, input.values);
  const row = { id: crypto.randomUUID(), appId, ...scope, version, values: input.values, updatedBy: actor, reason: input.reason };
  const links = await latestLinks(db, scope, appId, row.id);
  await db.batch([
    db.insert(billingOffers).values({ ...row, environment: scope.environment, organizationId: scope.organizationId }),
    ...links.map((link) => db.insert(billingOfferProducts).values(link)),
    audit(db, scope, {
      appId, actor, action: "offer.create", targetId: row.id, reason: input.reason,
      detail: { ...input.values, organizationId: scope.organizationId || null, revision: 1 },
    }),
  ]);
  return withLinks(db, await requireOffer(db, scope, appId, row.id));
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
      // Giá vừa đổi thì lần đối chiếu trước không còn đúng.
      db.update(billingOfferProducts).set({ checkedAt: null }).where(eq(billingOfferProducts.offerId, id)),
      audit(db, scope, {
        appId, actor, action: "offer.update", targetId: id, reason: input.reason,
        detail: { ...input.values, organizationId: scope.organizationId || null, revision },
      }),
    ]);
    if (!changed[0]) throw stale();
    return withLinks(db, changed[0]);
  } catch (error) {
    if (staleBatch(error)) throw stale();
    throw error;
  }
}

/** Cổng có khóa dùng được, hoặc lỗi nói rõ phải làm gì. */
export async function requireGateway(env: Env, db: Db, provider: BillingProvider): Promise<Gateway> {
  const gateway = await loadGateway(env, db, provider);
  if (!gateway) throw new AppError("service_paused", `Môi trường này chưa bật thanh toán qua ${billingProviderNames[provider]}`);
  if (!gateway.canCall) throw new AppError("service_paused", `Chưa có khóa để hỏi ${gateway.name}`);
  return gateway;
}

/** Gọi cổng thay cho nhân sự. Lỗi của cổng thành câu đọc được, không lộ nội dung phản hồi. */
export async function ask<T>(gateway: { provider: BillingProvider; name: string }, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AppError) throw error;
    console.error({ message: "billing provider failed", provider: gateway.provider, error: describeError(error) });
    throw new AppError("service_paused", `Chưa hỏi được ${gateway.name}. Hãy thử lại.`);
  }
}

const activeProvider = async (env: Env, db: Db, appId: string): Promise<BillingProvider> =>
  (await settingsOf(db, billingEnvironment(env), appId))?.activeProvider ?? "polar";

/** Đối chiếu một bản giá với sản phẩm ở cổng đang bán, hoặc ở cổng được chọn. */
export async function checkOffer(env: Env, db: Db, appId: string, id: string, chosen?: BillingProvider): Promise<OfferCheck> {
  const scope = draftScope(env);
  const provider = chosen ?? (await activeProvider(env, db, appId));
  const gateway = await requireGateway(env, db, provider);
  const row = await requireOffer(db, scope, appId, id);
  const ids = await productsOf(db, row, gateway);
  if (!ids) {
    if (row.organizationId && provider === "polar") throw notFound("bảng giá");
    throw new AppError(
      "invalid_state",
      provider === "polar" ? "Hãy sao chép bản nháp và chọn sản phẩm Polar" : `Chưa chọn sản phẩm ${gateway.name} cho bản giá này`,
    );
  }
  const problems = await ask(gateway, () => gateway.checkProducts(ids, row.values));
  const checkedAt = new Date();
  await db
    .update(billingOfferProducts)
    .set({ checkedAt: problems.length ? null : checkedAt })
    .where(and(eq(billingOfferProducts.offerId, id), eq(billingOfferProducts.provider, provider)));
  return { provider, ok: problems.length === 0, checkedAt: checkedAt.toISOString(), problems };
}

async function requireMatch(env: Env, db: Db, appId: string, id: string, provider: BillingProvider) {
  const { ok, problems } = await checkOffer(env, db, appId, id, provider);
  if (ok) return;
  const list = problems.map(({ message }) => message).join("; ");
  throw new AppError("invalid_state", `Chưa khớp với ${billingProviderNames[provider]}: ${list}`);
}

/** Công bố một bản nháp, hoặc quay về một bản đã ngừng. Đối chiếu lại với cổng đang bán ngay trước khi đổi. */
export async function publishOffer(env: Env, db: Db, appId: string, id: string, input: PublishOffer, actor: string): Promise<BillingOffer> {
  const scope = draftScope(env);
  const row = await requireOffer(db, scope, appId, id);
  if (row.revision !== input.revision) throw stale();
  if (row.status === "published") return withLinks(db, row);
  const provider = await activeProvider(env, db, appId);
  await requireMatch(env, db, appId, id, provider);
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
  await audit(db, scope, { appId, actor, action: "offer.publish", targetId: id, reason: input.reason, detail: { version: row.version, provider } });
  return withLinks(db, published);
}

/** Ghi sản phẩm của một cổng vào bản giá. Bản đang bán thì sản phẩm mới phải khớp giá mới được lưu. */
export async function setOfferLink(
  env: Env,
  db: Db,
  appId: string,
  id: string,
  provider: BillingProvider,
  input: SetOfferLink,
  actor: string,
): Promise<BillingOffer> {
  if (provider === "polar") throw new AppError("invalid_state", "Sản phẩm Polar được chọn ngay trong bản giá");
  const scope = draftScope(env);
  const gateway = await requireGateway(env, db, provider);
  const row = await requireOffer(db, scope, appId, id);
  if (row.status === "published") {
    const problems = await ask(gateway, () => gateway.checkProducts(input, row.values));
    if (problems.length)
      throw new AppError("invalid_state", `Chưa khớp với ${gateway.name}: ${problems.map(({ message }) => message).join("; ")}`);
  }
  const { reason, ...products } = input;
  const now = new Date();
  const values = {
    offerId: id,
    provider,
    accountId: gateway.organizationId,
    ...products,
    checkedAt: row.status === "published" ? now : null,
    changedBy: actor,
    updatedAt: now,
  };
  await db.batch([
    db
      .insert(billingOfferProducts)
      .values(values)
      .onConflictDoUpdate({ target: [billingOfferProducts.offerId, billingOfferProducts.provider], set: values }),
    audit(db, scope, { appId, actor, action: "offer.link", targetId: id, reason, detail: { provider, ...products } }),
  ]);
  return withLinks(db, row);
}

/** Tạo hai sản phẩm ở cổng theo đúng bản giá rồi nối vào bản giá đó. */
export async function createOfferProducts(
  env: Env,
  db: Db,
  app: { id: string; name: string },
  id: string,
  provider: BillingProvider,
  reason: string,
  actor: string,
): Promise<BillingOffer> {
  const gateway = await requireGateway(env, db, provider);
  const { createProducts } = gateway;
  if (!createProducts) throw new AppError("invalid_state", `Hãy tạo sản phẩm trên trang của ${gateway.name}`);
  const row = await requireOffer(db, draftScope(env), app.id, id);
  const current = (await linksOf(db, [id])).find((link) => link.provider === provider);
  const { feeEstimateBps, feeEstimateFixedCents } = current ?? DEFAULT_FEE;
  const ids = await ask(gateway, () => createProducts(row.values, app.name));
  return setOfferLink(env, db, app.id, id, provider, { ...ids, feeEstimateBps, feeEstimateFixedCents, reason }, actor);
}

const needsKeys = (name: string) => new AppError("invalid_state", `Chưa đặt khóa API hoặc khóa webhook của ${name}`);

/** Công tắc mở bán. Tắt chỉ chặn phiên mua mới: đơn đã thu, webhook và đối soát vẫn chạy. */
export async function setSales(env: Env, db: Db, appId: string, input: SetSales, actor: string): Promise<void> {
  const { environment, provider, gateway, products } = await salesState(env, db, appId);
  if (input.enabled) {
    if (!gateway) throw new AppError("service_paused", `Môi trường này chưa bật thanh toán qua ${billingProviderNames[provider]}`);
    if (!gateway.canCall || !gateway.canReceive) throw needsKeys(gateway.name);
    if (!ledgerReady()) throw new AppError("invalid_state", "Chưa nối ví credit với thanh toán");
    if (!products) throw new AppError("invalid_state", `Chưa công bố bảng giá có sản phẩm ${gateway.name}`);
  }
  const values = { appId, environment, salesEnabled: input.enabled, updatedBy: actor, updatedAt: new Date() };
  await db.batch([
    db
      .insert(billingSettings)
      .values(values)
      .onConflictDoUpdate({ target: [billingSettings.appId, billingSettings.environment], set: values }),
    audit(db, { environment }, {
      appId,
      actor,
      action: input.enabled ? "sales.open" : "sales.close",
      reason: input.reason,
      detail: { provider },
    }),
  ]);
}

/**
 * Chọn cổng cho các lần mua mới. Khách cũ ở cổng trước không bị ảnh hưởng: gia hạn, hoàn tiền và trang quản lý
 * vẫn đi qua cổng đã thu tiền. Đang mở bán thì sản phẩm ở cổng mới phải khớp giá trước khi chuyển.
 */
export async function setActiveProvider(env: Env, db: Db, appId: string, input: SetActiveProvider, actor: string): Promise<void> {
  const { environment, provider: before, offer, salesEnabled } = await salesState(env, db, appId);
  if (input.provider === before) return;
  const gateway = await requireGateway(env, db, input.provider);
  if (!gateway.canReceive) throw needsKeys(gateway.name);
  if (salesEnabled) {
    if (!offer) throw new AppError("invalid_state", "Chưa công bố bảng giá");
    await requireMatch(env, db, appId, offer.id, input.provider);
  }
  const values = { appId, environment, activeProvider: input.provider, updatedBy: actor, updatedAt: new Date() };
  await db.batch([
    db
      .insert(billingSettings)
      .values(values)
      .onConflictDoUpdate({ target: [billingSettings.appId, billingSettings.environment], set: values }),
    audit(db, { environment }, {
      appId,
      actor,
      action: "provider.switch",
      targetId: input.provider,
      reason: input.reason,
      detail: { before, after: input.provider, salesEnabled },
    }),
  ]);
}
