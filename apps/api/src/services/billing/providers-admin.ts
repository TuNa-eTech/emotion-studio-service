import {
  BillingProvider,
  type BillingProviderCard,
  type BillingProviderCheck,
  billingProviderNames,
  type BillingProviderStep,
  type SetProviderKey,
} from "@app-hub/contracts";
import { and, count, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import {
  billingConnections,
  billingEvents,
  billingOfferProducts,
  billingOrders,
  billingSubscriptions,
  billingSync,
} from "../../db/schema/index.ts";
import { AppError } from "../../lib/errors.ts";
import { guard, stale } from "../ledger.ts";
import { ask, audit, productsOf, requireGateway, salesState } from "./offers.ts";
import { accountOf, dodoClient, ensureWebhook, keyMatches, webhookProblems } from "./providers/dodo/client.ts";
import { billingEnvironment, loadGateway } from "./providers/registry.ts";
import { syncScope } from "./reconcile.ts";
import { inEnvironment } from "./scope.ts";
import { findConnection, readConnection, sealSecret } from "./secrets.ts";

/** Quản lý các cổng thanh toán trong CMS. Không hàm nào ở đây trả khóa ra ngoài. */
const iso = (date: Date | null | undefined) => date?.toISOString() ?? null;

const webhookUrl = (env: Env, provider: BillingProvider) => `${env.API_ORIGIN}/v1/webhooks/${provider}`;
/** Cổng chỉ gọi được địa chỉ công khai, nên máy local không tạo webhook được. */
function reachable(env: Env): boolean {
  const { protocol, hostname } = new URL(env.API_ORIGIN);
  return protocol === "https:" && hostname.includes(".") && !hostname.endsWith(".localhost") && !/^[\d.]+$/.test(hostname);
}

async function card(env: Env, db: Db, appId: string, id: BillingProvider, sales: Awaited<ReturnType<typeof salesState>>) {
  const environment = billingEnvironment(env);
  const [gateway, connection] = await Promise.all([loadGateway(env, db, id), findConnection(db, environment, id)]);
  const products = sales.offer && gateway ? await productsOf(db, sales.offer, gateway) : null;
  const ofApp = (table: typeof billingOrders | typeof billingSubscriptions | typeof billingEvents) =>
    and(inEnvironment(env, table), eq(table.provider, id), eq(table.appId, appId));
  const [live, orders, pending, lastEvent, synced] = await db.batch([
    db
      .select({ total: count() })
      .from(billingSubscriptions)
      .where(and(ofApp(billingSubscriptions), isNull(billingSubscriptions.endedAt))),
    db.select({ total: count() }).from(billingOrders).where(ofApp(billingOrders)),
    db
      .select({ total: count() })
      .from(billingEvents)
      .where(and(ofApp(billingEvents), eq(billingEvents.status, "pending"))),
    db
      .select({ at: max(billingEvents.receivedAt) })
      .from(billingEvents)
      .where(ofApp(billingEvents)),
    db
      .select({ at: max(billingSync.finishedAt) })
      .from(billingSync)
      .where(and(eq(billingSync.environment, environment), inArray(billingSync.scope, [syncScope(id), syncScope(id, appId)]))),
  ]);

  const missing: BillingProviderStep[] = [];
  if (!gateway?.canCall) missing.push("key");
  if (!gateway?.canReceive) missing.push("webhook");
  if (!sales.offer) missing.push("offer");
  else if (!products?.proProductId || !products.topUpProductId) missing.push("products");
  const connected = !missing.includes("key") && !missing.includes("webhook");
  const hasCustomers = (live[0]?.total ?? 0) > 0 || (orders[0]?.total ?? 0) > 0;
  const state = missing.includes("key")
    ? "disconnected"
    : sales.provider === id
      ? missing.length
        ? "incomplete"
        : "active"
      : connected && hasCustomers
        ? "serving"
        : missing.length
          ? "incomplete"
          : "ready";
  return {
    id,
    name: billingProviderNames[id],
    environment,
    state,
    selected: sales.provider === id,
    missing,
    keySource: id === "polar" ? "worker" : "cms",
    accountId: gateway?.organizationId ?? connection?.accountId ?? null,
    fingerprint: connection?.fingerprint ?? null,
    webhookUrl: webhookUrl(env, id),
    webhookReachable: reachable(env),
    changedBy: connection?.changedBy ?? null,
    changedAt: iso(connection?.updatedAt),
    liveSubscriptions: live[0]?.total ?? 0,
    orders: orders[0]?.total ?? 0,
    pendingEvents: pending[0]?.total ?? 0,
    lastEventAt: iso(lastEvent[0]?.at),
    lastReconciledAt: iso(synced[0]?.at),
  } satisfies BillingProviderCard;
}

export async function listProviders(env: Env, db: Db, appId: string): Promise<BillingProviderCard[]> {
  const sales = await salesState(env, db, appId);
  return Promise.all(BillingProvider.options.map((id) => card(env, db, appId, id, sales)));
}

const oneProvider = async (env: Env, db: Db, appId: string, id: BillingProvider) =>
  card(env, db, appId, id, await salesState(env, db, appId));

function requireEditable(provider: BillingProvider) {
  if (provider === "polar") throw new AppError("invalid_state", "Khóa Polar được đặt lúc deploy, không sửa trong CMS");
}

const changed = () => new AppError("conflict", "Kết nối vừa được người khác sửa. Tải lại rồi thử lại.");

/** Kiểm tra khóa với cổng rồi mới lưu bản mã hóa. Khóa cũ vẫn dùng được cho tới khi khóa mới đạt. */
export async function setProviderKey(
  env: Env,
  db: Db,
  appId: string,
  provider: BillingProvider,
  input: SetProviderKey,
  actor: string,
): Promise<BillingProviderCard> {
  requireEditable(provider);
  const { apiKey, webhookSecret, reason } = input;
  // Lý do được lưu dạng đọc được, nên không được lẫn khóa vào đó.
  if (reason.includes(apiKey) || (webhookSecret && reason.includes(webhookSecret)))
    throw new AppError("invalid_state", "Lý do không được chứa khóa");
  const environment = billingEnvironment(env);
  const name = billingProviderNames[provider];
  if (!keyMatches(apiKey, environment))
    throw new AppError(
      "invalid_state",
      environment === "production"
        ? `Cần khóa ${name} của chế độ thật, bắt đầu bằng dodo_live_`
        : `Môi trường thử chỉ nhận khóa ${name} của chế độ thử, bắt đầu bằng dodo_test_`,
    );
  const before = await findConnection(db, environment, provider);
  const accountId = await ask({ provider, name }, () => accountOf(dodoClient(apiKey, environment)));
  if (before && before.accountId !== accountId) {
    const order = await db
      .select({ id: billingOrders.id })
      .from(billingOrders)
      .where(and(eq(billingOrders.provider, provider), eq(billingOrders.environment, environment), ne(billingOrders.organizationId, accountId)))
      .limit(1)
      .get();
    // Đổi tài khoản thì không còn nhận được gia hạn và hoàn tiền của khách cũ.
    if (order) throw new AppError("invalid_state", `Khóa này thuộc tài khoản ${name} khác, trong khi tài khoản cũ đã có đơn`);
  }
  const owner = { environment, provider, accountId };
  const kept = before?.accountId === accountId ? before : null;
  const values = {
    ...owner,
    apiKey: await sealSecret(env, owner, "apiKey", apiKey),
    fingerprint: `••••${apiKey.slice(-4)}`,
    webhookId: webhookSecret ? null : (kept?.webhookId ?? null),
    webhookSecret: webhookSecret ? await sealSecret(env, owner, "webhookSecret", webhookSecret) : (kept?.webhookSecret ?? null),
    revision: (before?.revision ?? 0) + 1,
    changedBy: actor,
    updatedAt: new Date(),
  };
  const offers = sql`(SELECT id FROM billing_offers WHERE environment=${environment})`;
  try {
    await db.batch([
      guard(
        db,
        before
          ? sql`EXISTS (SELECT 1 FROM billing_connections WHERE environment=${environment} AND provider=${provider} AND revision=${before.revision})`
          : sql`NOT EXISTS (SELECT 1 FROM billing_connections WHERE environment=${environment} AND provider=${provider})`,
      ),
      db
        .insert(billingConnections)
        .values(values)
        .onConflictDoUpdate({ target: [billingConnections.environment, billingConnections.provider], set: values }),
      // Sản phẩm của tài khoản cũ không bán được bằng tài khoản mới.
      db
        .delete(billingOfferProducts)
        .where(
          and(
            eq(billingOfferProducts.provider, provider),
            ne(billingOfferProducts.accountId, accountId),
            sql`${billingOfferProducts.offerId} IN ${offers}`,
          ),
        ),
      audit(db, { environment }, {
        appId,
        actor,
        action: before ? "provider.key.replace" : "provider.key.set",
        targetId: provider,
        reason,
        detail: { accountId, fingerprint: values.fingerprint, webhookSecret: !!webhookSecret },
      }),
    ]);
  } catch (error) {
    if (stale(error)) throw changed();
    throw error;
  }
  return oneProvider(env, db, appId, provider);
}

/** Tạo webhook ở cổng rồi tự lấy khóa ký về, để không phải chép tay. Gọi lại thì dùng đúng webhook cũ. */
export async function createProviderWebhook(
  env: Env,
  db: Db,
  appId: string,
  provider: BillingProvider,
  reason: string,
  actor: string,
): Promise<BillingProviderCard> {
  requireEditable(provider);
  const environment = billingEnvironment(env);
  const name = billingProviderNames[provider];
  if (!reachable(env)) throw new AppError("invalid_state", `${name} không gọi tới được máy này. Hãy dán khóa webhook ở bước nhập khóa.`);
  const [row, connection] = await Promise.all([
    findConnection(db, environment, provider),
    readConnection(env, db, environment, provider),
  ]);
  const apiKey = connection?.apiKey;
  if (!row || !apiKey) throw new AppError("invalid_state", `Hãy nhập khóa ${name} trước`);
  const webhook = await ask({ provider, name }, () => ensureWebhook(dodoClient(apiKey, environment), webhookUrl(env, provider)));
  const sealed = await sealSecret(env, row, "webhookSecret", webhook.secret);
  try {
    await db.batch([
      db
        .update(billingConnections)
        .set({ webhookId: webhook.id, webhookSecret: sealed, revision: row.revision + 1, changedBy: actor, updatedAt: new Date() })
        .where(
          and(
            eq(billingConnections.environment, environment),
            eq(billingConnections.provider, provider),
            eq(billingConnections.revision, row.revision),
          ),
        ),
      guard(db, sql`changes() = 1`),
      audit(db, { environment }, { appId, actor, action: "provider.webhook", targetId: provider, reason, detail: { webhookId: webhook.id } }),
    ]);
  } catch (error) {
    if (stale(error)) throw changed();
    throw error;
  }
  return oneProvider(env, db, appId, provider);
}

/** Hỏi thẳng cổng xem khóa và webhook còn dùng được không. Không sửa gì. */
export async function checkProvider(env: Env, db: Db, provider: BillingProvider): Promise<BillingProviderCheck> {
  const gateway = await requireGateway(env, db, provider);
  const problems: string[] = [];
  if (!gateway.canReceive) problems.push("Chưa có khóa webhook");
  await ask(gateway, async () => {
    if (provider === "polar") return void (await gateway.listProducts());
    const connection = await readConnection(env, db, gateway.environment, provider);
    if (!connection?.apiKey) return;
    const client = dodoClient(connection.apiKey, gateway.environment);
    if ((await accountOf(client)) !== gateway.organizationId) problems.push("Khóa đang dùng thuộc tài khoản khác");
    if (reachable(env)) problems.push(...(await webhookProblems(client, webhookUrl(env, provider))));
  });
  return { provider, ok: problems.length === 0, checkedAt: new Date().toISOString(), problems };
}
