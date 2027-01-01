import type { ReconcileResult } from "@app-hub/contracts";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import type { Db } from "../../db/client.ts";
import { billingAdjustments, billingCheckouts, billingOrders, billingSubscriptions, billingSync } from "../../db/schema/index.ts";
import { findCheckout, syncReversal } from "./apply.ts";
import { refreshCheckout } from "./checkouts.ts";
import { eventOwner, processDue, processEvent, storeEvent } from "./inbox.ts";
import { ledgerReady } from "./ledger.ts";
import { describeError } from "./providers/errors.ts";
import { stamp } from "./providers/keys.ts";
import { loadGateway, loadGateways } from "./providers/registry.ts";
import type { Gateway, Item, LocalState, Resource, Scope } from "./providers/types.ts";

/*
 * Đối soát: đọc lại từ các cổng những gì webhook có thể đã bỏ lỡ. Mỗi thay đổi tìm thấy được đưa vào
 * cùng hộp thư với webhook, nên không có đường cấp quyền thứ hai.
 */
const RESOURCES: Resource[] = ["orders", "subscriptions", "refunds", "disputes"];
const PAGES_PER_RUN = 3;
const LEASE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Đọc lùi thêm vài ngày so với lần trước, phòng khi cổng tạo mục muộn hoặc phân trang bị xê dịch. */
const OVERLAP_MS = 3 * DAY_MS;
/** Dòng của đúng cổng và tài khoản này. */
const ofScope = (
  { provider, environment, organizationId }: Scope,
  table: { provider: SQLiteColumn; environment: SQLiteColumn; organizationId: SQLiteColumn },
) => and(eq(table.provider, provider), eq(table.environment, environment), eq(table.organizationId, organizationId));
const FEE_WATCH_MS = 60 * DAY_MS;
/** Chờ webhook một lúc rồi mới hỏi lại phiên mua. */
const CHECKOUT_WAIT_MS = 10 * 60_000;

/** Cổng ngoài Polar có mốc đọc riêng, vì mỗi cổng có danh sách riêng. */
export const syncScope = (provider: Scope["provider"], appId = "") => (provider === "polar" ? appId : `${provider}:${appId}`);

/** Trạng thái của bản đang giữ, theo mã của cổng. */
async function localStates(db: Db, { environment }: Scope, resource: Resource, ids: string[]): Promise<Map<string, LocalState>> {
  const found = new Map<string, LocalState>();
  const [o, s, a] = [billingOrders, billingSubscriptions, billingAdjustments];
  // D1 cho tối đa 100 tham số mỗi câu lệnh.
  for (let start = 0; start < ids.length; start += 50) {
    const part = ids.slice(start, start + 50);
    const rows =
      resource === "orders"
        ? await db
            .select({
              id: o.polarOrderId,
              at: o.polarModifiedAt,
              status: o.status,
              feeCents: o.feeCents,
              netCents: o.netCents,
              refundedCents: o.refundedCents,
            })
            .from(o)
            .where(and(eq(o.environment, environment), inArray(o.polarOrderId, part)))
        : resource === "subscriptions"
          ? await db
              .select({
                id: s.polarSubscriptionId,
                at: s.polarModifiedAt,
                status: s.status,
                periodEnd: s.periodEnd,
                cancelAtPeriodEnd: s.cancelAtPeriodEnd,
              })
              .from(s)
              .where(and(eq(s.environment, environment), inArray(s.polarSubscriptionId, part)))
          : await db
              .select({ id: a.polarId, at: a.polarModifiedAt, status: a.status })
              .from(a)
              .where(
                and(
                  eq(a.environment, environment),
                  eq(a.kind, resource === "refunds" ? "refund" : "dispute"),
                  inArray(a.polarId, part),
                ),
              );
    for (const { id, ...state } of rows) found.set(id, state);
  }
  return found;
}

/** Đưa vào hộp thư những mục khác bản đang giữ. Cùng một phiên bản của một mục chỉ vào một lần. */
async function ingest(env: Env, db: Db, gateway: Gateway, resource: Resource, items: Item[], force = false) {
  const local = await localStates(
    db,
    gateway,
    resource,
    items.map(({ id }) => id),
  );
  let changed = 0;
  let processed = 0;
  // Cũ trước, để đơn đầu tiên của thuê bao được cấp trước đơn gia hạn.
  for (const item of items.toReversed()) {
    const state = local.get(item.id);
    if (!force && state && item.known(state)) continue;
    changed += 1;
    const id = await storeEvent(db, gateway, {
      key: `reconcile:${resource}:${item.id}:${item.version}${force ? `:${crypto.randomUUID()}` : ""}`,
      source: "reconcile",
      data: item.data,
      ...gateway.wrap(resource, item),
    });
    if (await processEvent(env, db, id)) processed += 1;
  }
  return { scanned: items.length, changed, processed };
}

const ownerOf = (db: Db, gateway: Gateway, resource: Resource, item: Item) =>
  eventOwner(db, gateway, gateway.wrap(resource, item).type, item.data);

async function scan(
  env: Env,
  db: Db,
  gateway: Gateway,
  resource: Resource,
  appId?: string,
): Promise<ReconcileResult> {
  const total = { scanned: 0, changed: 0, processed: 0, done: false };
  const now = new Date();
  const { environment } = gateway;
  const scope = syncScope(gateway.provider, appId);
  const key = and(eq(billingSync.environment, environment), eq(billingSync.scope, scope), eq(billingSync.resource, resource));
  await db.insert(billingSync).values({ environment, scope, resource }).onConflictDoNothing();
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
      const { items, last } = await gateway.list(resource, page);
      // Đối soát thủ công không xử lý và không đếm mục của app khác. Cron đọc toàn tài khoản bằng mốc riêng.
      const mine: Item[] = [];
      for (const item of items) {
        if (!appId || (await ownerOf(db, gateway, resource, item)) === appId) mine.push(item);
      }
      const result = await ingest(env, db, gateway, resource, mine);
      total.scanned += result.scanned;
      total.changed += result.changed;
      total.processed += result.processed;
      const oldest = items.at(-1);
      total.done = last || (oldest !== undefined && new Date(oldest.createdAt).getTime() < until);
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
async function recheck(env: Env, db: Db, gateway: Gateway, appId?: string): Promise<void> {
  const now = Date.now();
  const stale = new Date(now - DAY_MS);
  // Một mục hỏng không được chặn các mục sau nó.
  const one = async (resource: Resource, load: () => Promise<Item[]>) => {
    try {
      for (const item of await load()) {
        if (!appId || (await ownerOf(db, gateway, resource, item)) === appId) await ingest(env, db, gateway, resource, [item]);
      }
    } catch (error) {
      console.error({ message: "billing recheck failed", provider: gateway.provider, resource, error: describeError(error) });
    }
  };
  const orders = await db
    .select({ id: billingOrders.id, polarId: billingOrders.polarOrderId })
    .from(billingOrders)
    .where(
      and(
        ofScope(gateway, billingOrders),
        appId ? eq(billingOrders.appId, appId) : undefined,
        or(isNull(billingOrders.feeCents), eq(billingOrders.fulfillment, "waiting")),
        gt(billingOrders.polarCreatedAt, new Date(now - FEE_WATCH_MS)),
        or(isNull(billingOrders.checkedAt), lt(billingOrders.checkedAt, new Date(now - 3_600_000))),
      ),
    )
    .orderBy(asc(billingOrders.checkedAt))
    .limit(10);
  for (const { id, polarId } of orders) {
    await one("orders", () => gateway.find("orders", [polarId]));
    await db.update(billingOrders).set({ checkedAt: new Date() }).where(eq(billingOrders.id, id));
  }

  const subscriptions = await db
    .select()
    .from(billingSubscriptions)
    .where(
      and(
        ofScope(gateway, billingSubscriptions),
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
      const { item, value: sub } = await gateway.findSubscription(row.polarSubscriptionId);
      if (sub.id !== row.polarSubscriptionId || stamp(sub) < row.polarModifiedAt) continue;
      const checkout = await findCheckout(db, gateway, [sub.checkout_id], [sub.metadata["checkout_ref"]]);
      if (!checkout || checkout.id !== row.checkoutId || checkout.appId !== row.appId || checkout.userId !== row.userId) continue;
      if (!item.known({ ...row, at: row.polarModifiedAt })) {
        // Bản mới chỉ được ghi nhận qua đường xử lý sự kiện, kể cả khi cần cách ly vì sai chủ.
        await ingest(env, db, gateway, "subscriptions", [item]);
        continue;
      }
      // Hộp thư bỏ qua bản không có gì mới. Chỉ xác nhận nếu đúng toàn bộ ảnh đang giữ.
      if (
        sub.customer_id !== row.polarCustomerId ||
        sub.customer.external_id !== row.userId ||
        sub.customer.organization_id !== gateway.organizationId ||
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
      console.error({ message: "billing recheck failed", resource: "subscriptions", error: describeError(error) });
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
          eq(billingAdjustments.environment, gateway.environment),
          ofScope(gateway, billingOrders),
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
    await one("refunds", () =>
      gateway.find(
        "refunds",
        refunds.map(({ polarId }) => polarId),
      ),
    );
  }
  for (const { id, polarId } of await unfinished("dispute", ["won", "lost", "prevented"], 20)) {
    await asked([id]);
    await one("disputes", () => gateway.find("disputes", [polarId]));
  }

  const checkouts = await db
    .select({ id: billingCheckouts.id, polarId: billingCheckouts.polarCheckoutId })
    .from(billingCheckouts)
    .where(
      and(
        ofScope(gateway, billingCheckouts),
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
      await refreshCheckout(db, gateway, polarId);
    } catch (error) {
      console.error({ message: "billing recheck failed", resource: "checkouts", error: describeError(error) });
    }
  }
}

/**
 * Lưới đỡ cho phần credit chưa thu hồi được. Job trả credit thì đã tự trả nợ trong giao dịch của nó.
 * Đọc từ đơn chứ không từ việc cần xem: nhân sự bỏ qua lời nhắc không có nghĩa là bỏ khoản phải thu.
 */
async function retryReversals(db: Db, scope: Scope): Promise<void> {
  if (!ledgerReady()) return;
  const rows = await db
    .select({ id: billingOrders.id })
    .from(billingOrders)
    .where(
      and(
        ofScope(scope, billingOrders),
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
      await syncReversal(db, scope, id);
    } catch (error) {
      console.error({ message: "billing reversal failed", orderId: id, error: describeError(error) });
    }
  }
}

export async function reconcile(env: Env, db: Db, appId?: string): Promise<ReconcileResult> {
  const total: ReconcileResult = { scanned: 0, changed: 0, processed: 0, done: true };
  const gateways = (await loadGateways(env, db)).filter(({ canCall }) => canCall);
  if (!gateways.length) return { ...total, done: false };
  const failures: unknown[] = [];
  for (const gateway of gateways) {
    // Một cổng hỏng không được chặn việc đối soát cổng còn lại.
    try {
      for (const resource of RESOURCES) {
        const result = await scan(env, db, gateway, resource, appId);
        total.scanned += result.scanned;
        total.changed += result.changed;
        total.processed += result.processed;
        total.done &&= result.done;
      }
      await recheck(env, db, gateway, appId);
    } catch (error) {
      console.error({ message: "billing reconcile failed", provider: gateway.provider, error: describeError(error) });
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
  return total;
}

/** Hỏi lại đúng một đơn và xử lý lại từ đầu, kể cả khi cổng không đổi gì. Dùng khi nhân sự bấm đồng bộ. */
export async function resyncOrder(
  env: Env,
  db: Db,
  appId: string,
  { provider, polarOrderId }: { provider: Scope["provider"]; polarOrderId: string },
): Promise<boolean> {
  const gateway = await loadGateway(env, db, provider);
  if (!gateway?.canCall) return false;
  const [item] = await gateway.find("orders", [polarOrderId]);
  if (item?.id !== polarOrderId || (await ownerOf(db, gateway, "orders", item)) !== appId) return false;
  await ingest(env, db, gateway, "orders", [item], true);
  return true;
}

/** Chạy theo cron. Từng bước độc lập: một cổng hỏng không được chặn việc xử lý sự kiện đã nhận. */
export async function sweepBilling(env: Env, db: Db): Promise<void> {
  const steps = {
    events: () => processDue(env, db),
    reversals: async () => {
      for (const gateway of await loadGateways(env, db)) await retryReversals(db, gateway);
    },
    reconcile: () => reconcile(env, db),
  };
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run();
    } catch (error) {
      console.error({ message: "billing sweep failed", step, error: describeError(error) });
    }
  }
}
