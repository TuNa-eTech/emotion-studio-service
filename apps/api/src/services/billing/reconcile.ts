import type { ReconcileResult } from "@app-hub/contracts";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingAdjustments, billingCheckouts, billingOrders, billingSubscriptions, billingSync } from "../../db/schema/index.ts";
import { PolarSubscription } from "./payloads.ts";
import { findCheckout, syncReversal } from "./apply.ts";
import { refreshCheckout } from "./checkouts.ts";
import { eventOwner, processDue, processEvent, storeEvent } from "./inbox.ts";
import { ledgerReady } from "./ledger.ts";
import { describePolarError, polarClient, type PolarClient, polarConfig, type PolarConfig, stamp } from "./polar.ts";

/*
 * Đối soát: đọc lại từ Polar những gì webhook có thể đã bỏ lỡ. Mỗi thay đổi tìm thấy được đưa vào
 * cùng hộp thư với webhook, nên không có đường cấp quyền thứ hai.
 */
type Resource = (typeof billingSync.$inferSelect)["resource"];
interface Item {
  id: string;
  created_at: string;
  modified_at: string | null;
}

const RESOURCES: Resource[] = ["orders", "subscriptions", "refunds", "disputes"];
const TYPE: Record<Resource, string> = {
  orders: "order.updated",
  subscriptions: "subscription.updated",
  refunds: "refund.updated",
  disputes: "dispute.updated",
};
const PAGE_SIZE = 100;
const PAGES_PER_RUN = 3;
const LEASE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Đọc lùi thêm vài ngày so với lần trước, phòng khi Polar tạo mục muộn hoặc phân trang bị xê dịch. */
const OVERLAP_MS = 3 * DAY_MS;
const FEE_WATCH_MS = 60 * DAY_MS;
/** Chờ webhook một lúc rồi mới hỏi lại phiên mua. */
const CHECKOUT_WAIT_MS = 10 * 60_000;

async function fetchPage(client: PolarClient, resource: Resource, organizationId: string, page: number) {
  const query = { organization_id: organizationId, page, limit: PAGE_SIZE };
  // Riêng thuê bao, Polar không cho sắp theo ngày tạo.
  const result =
    resource === "subscriptions"
      ? await client.subscriptions.list({ ...query, sorting: ["-started_at"] })
      : await client[resource].list({ ...query, sorting: ["-created_at"] });
  return { items: result.items as Item[], last: page >= result.pagination.max_page };
}

/** Mốc sửa của bản đang giữ, theo mã Polar. */
async function localStamps(db: Db, { environment }: PolarConfig, resource: Resource, ids: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  // D1 cho tối đa 100 tham số mỗi câu lệnh.
  for (let start = 0; start < ids.length; start += 50) {
    const part = ids.slice(start, start + 50);
    const rows =
      resource === "orders"
        ? await db
            .select({ id: billingOrders.polarOrderId, at: billingOrders.polarModifiedAt })
            .from(billingOrders)
            .where(and(eq(billingOrders.environment, environment), inArray(billingOrders.polarOrderId, part)))
        : resource === "subscriptions"
          ? await db
              .select({ id: billingSubscriptions.polarSubscriptionId, at: billingSubscriptions.polarModifiedAt })
              .from(billingSubscriptions)
              .where(and(eq(billingSubscriptions.environment, environment), inArray(billingSubscriptions.polarSubscriptionId, part)))
          : await db
              .select({ id: billingAdjustments.polarId, at: billingAdjustments.polarModifiedAt })
              .from(billingAdjustments)
              .where(
                and(
                  eq(billingAdjustments.environment, environment),
                  eq(billingAdjustments.kind, resource === "refunds" ? "refund" : "dispute"),
                  inArray(billingAdjustments.polarId, part),
                ),
              );
    for (const { id, at } of rows) found.set(id, at);
  }
  return found;
}

/** Đưa vào hộp thư những mục mới hơn bản đang giữ. Cùng một phiên bản của một mục chỉ vào một lần. */
async function ingest(env: Env, db: Db, config: PolarConfig, resource: Resource, items: Item[], force = false) {
  const local = await localStamps(
    db,
    config,
    resource,
    items.map(({ id }) => id),
  );
  let changed = 0;
  let processed = 0;
  // Cũ trước, để đơn đầu tiên của thuê bao được cấp trước đơn gia hạn.
  for (const item of items.toReversed()) {
    const at = stamp(item);
    const known = local.get(item.id);
    if (!force && known !== undefined && known >= at) continue;
    changed += 1;
    const type = TYPE[resource];
    const id = await storeEvent(db, config, {
      key: `reconcile:${resource}:${item.id}:${at}${force ? `:${crypto.randomUUID()}` : ""}`,
      source: "reconcile",
      type,
      data: item,
      body: JSON.stringify({ type, timestamp: new Date().toISOString(), data: item }),
    });
    if (await processEvent(env, db, id)) processed += 1;
  }
  return { scanned: items.length, changed, processed };
}

async function scan(
  env: Env,
  db: Db,
  client: PolarClient,
  config: PolarConfig,
  resource: Resource,
  appId?: string,
): Promise<ReconcileResult> {
  const total = { scanned: 0, changed: 0, processed: 0, done: false };
  const now = new Date();
  const scope = appId ?? "";
  const key = and(eq(billingSync.environment, config.environment), eq(billingSync.scope, scope), eq(billingSync.resource, resource));
  await db.insert(billingSync).values({ environment: config.environment, scope, resource }).onConflictDoNothing();
  const state = await db
    .update(billingSync)
    .set({ lockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(and(key, or(isNull(billingSync.lockedUntil), lt(billingSync.lockedUntil, now))))
    .returning()
    .get();
  if (!state) return total;

  const startedAt = state.startedAt ?? now;
  const until = state.syncedUntil ? state.syncedUntil.getTime() - OVERLAP_MS : 0;
  let page = state.startedAt ? state.page : 1;
  try {
    for (let read = 0; read < PAGES_PER_RUN && !total.done; read += 1) {
      const { items, last } = await fetchPage(client, resource, config.organizationId, page);
      // Đối soát thủ công không xử lý và không đếm mục của app khác. Cron đọc toàn tổ chức bằng mốc riêng.
      const mine = [];
      for (const item of items) {
        if (!appId || (await eventOwner(db, config, TYPE[resource], item)) === appId) mine.push(item);
      }
      const result = await ingest(env, db, config, resource, mine);
      total.scanned += result.scanned;
      total.changed += result.changed;
      total.processed += result.processed;
      const oldest = items.at(-1);
      total.done = last || !oldest || new Date(oldest.created_at).getTime() < until;
      page += 1;
    }
    await db
      .update(billingSync)
      .set(
        total.done
          ? { lockedUntil: null, page: 1, startedAt: null, syncedUntil: startedAt, finishedAt: new Date() }
          : // Có đơn mới chen vào đầu danh sách thì trang bị đẩy lùi; đọc lại một trang để không sót.
            { lockedUntil: null, page: Math.max(1, page - 1), startedAt },
      )
      .where(key);
  } catch (error) {
    await db.update(billingSync).set({ lockedUntil: null, page, startedAt }).where(key);
    throw error;
  }
  return total;
}

/** Những mục cũ có thể đổi mà danh sách theo ngày tạo không thấy: phí về muộn, thuê bao sang kỳ, hoàn tiền và tranh chấp chưa xong, phiên mua mất sự kiện cuối. */
async function recheck(env: Env, db: Db, client: PolarClient, config: PolarConfig, appId?: string): Promise<void> {
  const now = Date.now();
  const stale = new Date(now - DAY_MS);
  // Một mục hỏng không được chặn các mục sau nó.
  const one = async (resource: Resource, load: () => Promise<Item>) => {
    try {
      const item = await load();
      if (appId && (await eventOwner(db, config, TYPE[resource], item)) !== appId) return;
      await ingest(env, db, config, resource, [item]);
    } catch (error) {
      console.error({ message: "billing recheck failed", resource, error: describePolarError(error) });
    }
  };
  const orders = await db
    .select({ id: billingOrders.id, polarId: billingOrders.polarOrderId })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.environment, config.environment),
        eq(billingOrders.organizationId, config.organizationId),
        appId ? eq(billingOrders.appId, appId) : undefined,
        or(isNull(billingOrders.feeCents), eq(billingOrders.fulfillment, "waiting")),
        gt(billingOrders.polarCreatedAt, new Date(now - FEE_WATCH_MS)),
        or(isNull(billingOrders.checkedAt), lt(billingOrders.checkedAt, new Date(now - 3_600_000))),
      ),
    )
    .orderBy(asc(billingOrders.checkedAt))
    .limit(10);
  for (const { id, polarId } of orders) {
    await one("orders", () => client.orders.get(polarId));
    await db.update(billingOrders).set({ checkedAt: new Date() }).where(eq(billingOrders.id, id));
  }

  const subscriptions = await db
    .select()
    .from(billingSubscriptions)
    .where(
      and(
        eq(billingSubscriptions.environment, config.environment),
        eq(billingSubscriptions.organizationId, config.organizationId),
        appId ? eq(billingSubscriptions.appId, appId) : undefined,
        isNull(billingSubscriptions.endedAt),
        or(
          isNull(billingSubscriptions.checkedAt),
          lt(billingSubscriptions.checkedAt, stale),
          and(lt(billingSubscriptions.periodEnd, new Date(now)), lt(billingSubscriptions.checkedAt, new Date(now - 3_600_000))),
        ),
      ),
    )
    .orderBy(asc(billingSubscriptions.checkedAt), asc(billingSubscriptions.id))
    .limit(10);
  // checkedAt chỉ xoay lịch hỏi, kể cả khi mạng lỗi hoặc Worker dừng giữa lượt.
  if (subscriptions.length) {
    // Giữ nguyên bằng chứng trong DB, tránh cả $onUpdateFn của Drizzle và ghi đè webhook đồng thời.
    await db
      .update(billingSubscriptions)
      .set({ checkedAt: new Date(), updatedAt: sql`${billingSubscriptions.updatedAt}` })
      .where(
        inArray(
          billingSubscriptions.id,
          subscriptions.map((row) => row.id),
        ),
      );
  }
  for (const row of subscriptions) {
    try {
      const item = await client.subscriptions.get(row.polarSubscriptionId);
      const sub = PolarSubscription.parse(item);
      if (sub.id !== row.polarSubscriptionId || stamp(sub) < row.polarModifiedAt) continue;
      const checkout = await findCheckout(db, config, [sub.checkout_id], [sub.metadata["checkout_ref"]]);
      if (!checkout || checkout.id !== row.checkoutId || checkout.appId !== row.appId || checkout.userId !== row.userId) continue;
      if (stamp(sub) > row.polarModifiedAt) {
        // Bản mới chỉ được ghi nhận qua đường xử lý sự kiện, kể cả khi cần cách ly vì sai chủ.
        await ingest(env, db, config, "subscriptions", [item]);
        continue;
      }
      // Hộp thư bỏ qua bản cùng mốc sửa. Chỉ xác nhận nếu đúng toàn bộ ảnh đang giữ.
      if (
        sub.customer_id !== row.polarCustomerId ||
        sub.customer.external_id !== row.userId ||
        sub.customer.organization_id !== config.organizationId ||
        checkout.kind !== "pro" ||
        sub.product_id !== checkout.productId ||
        sub.ended_at !== null
      )
        continue;
      const s = billingSubscriptions;
      const observed = new Date();
      await db
        .update(s)
        .set({ updatedAt: observed })
        .where(
          and(
            eq(s.id, row.id),
            eq(s.polarModifiedAt, row.polarModifiedAt),
            eq(s.checkoutId, checkout.id),
            eq(s.polarCustomerId, sub.customer_id),
            eq(s.status, sub.status),
            eq(s.cancelAtPeriodEnd, sub.cancel_at_period_end),
            isNull(s.endedAt),
            eq(s.periodStart, new Date(sub.current_period_start)),
            eq(s.periodEnd, new Date(sub.current_period_end)),
            lt(s.updatedAt, observed),
          ),
        );
    } catch (error) {
      console.error({ message: "billing recheck failed", resource: "subscriptions", error: describePolarError(error) });
    }
  }

  // Hoàn tiền và tranh chấp chưa xong được hỏi theo mã tới khi có kết quả, dù đã tạo từ bao giờ.
  const unfinished = (kind: "refund" | "dispute", final: string[], limit: number) =>
    db
      .select({ id: billingAdjustments.id, polarId: billingAdjustments.polarId })
      .from(billingAdjustments)
      .innerJoin(billingOrders, eq(billingOrders.id, billingAdjustments.orderId))
      .where(
        and(
          eq(billingAdjustments.environment, config.environment),
          eq(billingOrders.organizationId, config.organizationId),
          appId ? eq(billingOrders.appId, appId) : undefined,
          eq(billingAdjustments.kind, kind),
          notInArray(billingAdjustments.status, final),
        ),
      )
      .orderBy(asc(billingAdjustments.updatedAt), asc(billingAdjustments.id))
      .limit(limit);
  // Ghi lượt hỏi trước khi gọi mạng: mục luôn lỗi cũng phải nhường chỗ cho mục sau.
  const asked = (ids: string[]) => db.update(billingAdjustments).set({ updatedAt: new Date() }).where(inArray(billingAdjustments.id, ids));

  const refunds = await unfinished("refund", ["succeeded", "failed", "canceled"], 50);
  if (refunds.length) {
    await asked(refunds.map(({ id }) => id));
    const wanted = refunds.map(({ polarId }) => polarId);
    try {
      const { items } = await client.refunds.list({ id: wanted, organization_id: config.organizationId, limit: PAGE_SIZE });
      for (const item of items) if (wanted.includes(item.id)) await one("refunds", async () => item);
    } catch (error) {
      console.error({ message: "billing recheck failed", resource: "refunds", error: describePolarError(error) });
    }
  }
  for (const { id, polarId } of await unfinished("dispute", ["won", "lost", "prevented"], 20)) {
    await asked([id]);
    await one("disputes", () => client.disputes.get(polarId));
  }

  const checkouts = await db
    .select({ id: billingCheckouts.id, polarId: billingCheckouts.polarCheckoutId })
    .from(billingCheckouts)
    .where(
      and(
        eq(billingCheckouts.environment, config.environment),
        eq(billingCheckouts.organizationId, config.organizationId),
        appId ? eq(billingCheckouts.appId, appId) : undefined,
        isNotNull(billingCheckouts.polarCheckoutId),
        lt(billingCheckouts.updatedAt, new Date(now - CHECKOUT_WAIT_MS)),
        or(
          eq(billingCheckouts.status, "processing"),
          and(eq(billingCheckouts.status, "open"), lt(billingCheckouts.expiresAt, new Date(now))),
        ),
      ),
    )
    .orderBy(asc(billingCheckouts.updatedAt), asc(billingCheckouts.id))
    .limit(10);
  for (const { id, polarId } of checkouts) {
    if (!polarId) continue;
    try {
      await db.update(billingCheckouts).set({ updatedAt: new Date() }).where(eq(billingCheckouts.id, id));
      await refreshCheckout(db, client, config, polarId);
    } catch (error) {
      console.error({ message: "billing recheck failed", resource: "checkouts", error: describePolarError(error) });
    }
  }
}

/**
 * Lưới đỡ cho phần credit chưa thu hồi được. Job trả credit thì đã tự trả nợ trong giao dịch của nó.
 * Đọc từ đơn chứ không từ việc cần xem: nhân sự bỏ qua lời nhắc không có nghĩa là bỏ khoản phải thu.
 */
async function retryReversals(db: Db, config: PolarConfig): Promise<void> {
  if (!ledgerReady()) return;
  const rows = await db
    .select({ id: billingOrders.id })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.environment, config.environment),
        eq(billingOrders.organizationId, config.organizationId),
        eq(billingOrders.fulfillment, "granted"),
        // Lô đang khóa cũng được tính lại, để khóa tạm của sự kiện đã bỏ qua không ở lại mãi.
        or(gt(billingOrders.reversalTarget, billingOrders.reversedCredits), eq(billingOrders.lotFrozen, true)),
      ),
    )
    .orderBy(asc(billingOrders.updatedAt), asc(billingOrders.id))
    .limit(20);
  for (const { id } of rows) {
    try {
      // Đẩy xuống cuối hàng trước khi làm, để đơn hỏng hoặc đã tiêu hết không chặn các đơn sau.
      await db.update(billingOrders).set({ updatedAt: new Date() }).where(eq(billingOrders.id, id));
      await syncReversal(db, config, id);
    } catch (error) {
      console.error({ message: "billing reversal failed", orderId: id, error: describePolarError(error) });
    }
  }
}

export async function reconcile(env: Env, db: Db, appId?: string): Promise<ReconcileResult> {
  const config = polarConfig(env);
  const client = polarClient(config);
  const total: ReconcileResult = { scanned: 0, changed: 0, processed: 0, done: true };
  if (!config || !client) return { ...total, done: false };
  for (const resource of RESOURCES) {
    const result = await scan(env, db, client, config, resource, appId);
    total.scanned += result.scanned;
    total.changed += result.changed;
    total.processed += result.processed;
    total.done &&= result.done;
  }
  await recheck(env, db, client, config, appId);
  return total;
}

/** Hỏi lại đúng một đơn và xử lý lại từ đầu, kể cả khi Polar không đổi gì. Dùng khi nhân sự bấm đồng bộ. */
export async function resyncOrder(env: Env, db: Db, appId: string, polarOrderId: string): Promise<boolean> {
  const config = polarConfig(env);
  const client = polarClient(config);
  if (!config || !client) return false;
  const order = await client.orders.get(polarOrderId);
  if (order.id !== polarOrderId || (await eventOwner(db, config, TYPE.orders, order)) !== appId) return false;
  await ingest(env, db, config, "orders", [order], true);
  return true;
}

/** Chạy theo cron. Từng bước độc lập: Polar hỏng không được chặn việc xử lý sự kiện đã nhận. */
export async function sweepBilling(env: Env, db: Db): Promise<void> {
  const config = polarConfig(env);
  if (!config) return;
  const steps = { events: () => processDue(env, db), reversals: () => retryReversals(db, config), reconcile: () => reconcile(env, db) };
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run();
    } catch (error) {
      console.error({ message: "billing sweep failed", step, error: describePolarError(error) });
    }
  }
}
