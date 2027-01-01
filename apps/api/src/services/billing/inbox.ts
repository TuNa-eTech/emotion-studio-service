import type { BillingProvider } from "@app-hub/contracts";
import { and, eq, isNull, lt, lte, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.ts";
import { billingEvents, billingOrders, billingSubscriptions } from "../../db/schema/index.ts";
import { AppError, notFound } from "../../lib/errors.ts";
import { applyChange, findCheckout, NotReady, openIssue } from "./apply.ts";
import { currentLedger, LedgerUnavailable, runBatch } from "./ledger.ts";
import { holdOnReceipt } from "./pending.ts";
import { describeError } from "./providers/errors.ts";
import { moduleOf } from "./providers/modules.ts";
import { loadGateway, loadGateways } from "./providers/registry.ts";
import { type Gateway, ProviderUnavailable, type Scope } from "./providers/types.ts";

/*
 * Hộp thư sự kiện của mọi cổng. Webhook chỉ kiểm tra chữ ký, lưu nguyên văn rồi trả lời; việc áp vào sổ chạy sau.
 * Worker dừng ở bất kỳ đâu thì sự kiện vẫn còn ở trạng thái chờ và lượt quét định kỳ làm tiếp.
 */
type Row = typeof billingEvents.$inferSelect;

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 12;
/** Lỗi cấu hình thì hỏi lại sau một lúc, không tính là một lần thử. */
const SETUP_RETRY_MS = 5 * 60_000;
const backoff = (attempts: number) => Math.min(2 ** attempts * 30_000, 3_600_000);

/** Kiểm tra chữ ký trên đúng chuỗi byte nhận được. Trả về mã dòng đã lưu, hoặc null khi sự kiện không liên quan. */
export async function receiveWebhook(
  env: Env,
  db: Db,
  provider: BillingProvider,
  headers: Headers,
  body: string,
): Promise<string | null> {
  const gateway = await loadGateway(env, db, provider);
  if (!gateway?.canReceive) throw notFound("webhook");
  const event = await gateway.verify(headers, body);
  if (!event) return null;
  return storeEvent(db, gateway, {
    key: headers.get("webhook-id") ?? "",
    source: "webhook",
    ...event,
    body,
    signature: headers.get("webhook-signature"),
    signedAt: Number(headers.get("webhook-timestamp")),
  });
}

/** Không suy đoán app theo email, sản phẩm hay appId do bên ngoài gửi. Kể cả sự kiện sai số tiền
 * vẫn có thể hiện trong danh sách cần kiểm tra khi đối chiếu được phiên mua gốc. */
export async function eventOwner(db: Db, scope: Scope, type: string, data: unknown): Promise<string | null> {
  const ref = moduleOf(scope.provider).references(scope, type, data);
  if (!ref) return null;
  if (ref.resource === "refund" || ref.resource === "dispute") {
    if (!ref.orderId) return null;
    const order = await db
      .select({ appId: billingOrders.appId })
      .from(billingOrders)
      .where(
        and(
          eq(billingOrders.provider, scope.provider),
          eq(billingOrders.environment, scope.environment),
          eq(billingOrders.organizationId, scope.organizationId),
          eq(billingOrders.polarOrderId, ref.orderId),
        ),
      )
      .get();
    return order?.appId ?? null;
  }
  const checkout = await findCheckout(db, scope, ref.checkoutIds, ref.refs);
  if (checkout || !ref.subscriptionId) return checkout?.appId ?? null;
  const subscription = await db
    .select({ appId: billingSubscriptions.appId })
    .from(billingSubscriptions)
    .where(
      and(
        eq(billingSubscriptions.provider, scope.provider),
        eq(billingSubscriptions.environment, scope.environment),
        eq(billingSubscriptions.organizationId, scope.organizationId),
        eq(billingSubscriptions.polarSubscriptionId, ref.subscriptionId),
      ),
    )
    .get();
  return subscription?.appId ?? null;
}

export async function storeEvent(
  db: Db,
  { provider, environment, organizationId }: Scope,
  event: Pick<Row, "key" | "source" | "type" | "body"> & { data: unknown; signature?: string | null; signedAt?: number },
): Promise<string> {
  const { data, ...values } = event;
  const scope = { provider, environment, organizationId };
  const byKey = and(eq(billingEvents.environment, environment), eq(billingEvents.key, event.key));
  try {
    const appId = await eventOwner(db, scope, event.type, data);
    // Lưu và tạm khóa đúng lô liên quan cùng lúc: Worker chết trước khi áp thì credit sắp thu hồi vẫn không dùng được.
    await runBatch(
      db,
      db
        .insert(billingEvents)
        .values({
          ...scope,
          appId,
          ...values,
          polarId: moduleOf(provider).references(scope, event.type, data)?.id ?? WithId.safeParse(data).data?.id ?? null,
          nextAttemptAt: new Date(),
        })
        .onConflictDoNothing(),
      ...holdOnReceipt(db, scope, currentLedger(), event),
    );
    const row = await db.select({ id: billingEvents.id }).from(billingEvents).where(byKey).get();
    if (!row) throw new Error("event missing after insert");
    return row.id;
  } catch (error) {
    // Lỗi của Drizzle chép cả nội dung sự kiện, có email và địa chỉ của khách. Không để nó ra log.
    throw new Error(`billing event not stored: ${describeError(error)}`);
  }
}
/** Sự kiện của tổ chức khác không có chủ nhưng vẫn ghi mã để nhân sự tra được. */
const WithId = z.object({ id: z.string() });

/** Hoàn tiền → đơn → thuê bao là chuỗi dài nhất. */
const MAX_MISSING = 2;

/** Sự kiện đến trước thứ nó dựa vào: hỏi cổng mục còn thiếu, áp mục đó rồi làm lại. */
async function withMissing(db: Db, gateway: Gateway, run: () => Promise<void>, left = MAX_MISSING): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof NotReady) || !gateway.canCall || left === 0) throw error;
    const missing = await gateway.fetch(error.needs.resource, error.needs.id);
    await withMissing(db, gateway, () => applyChange(db, gateway, missing, new Date()), left - 1);
    await run();
  }
}

/** Xử lý một sự kiện. Hai nơi gọi cùng lúc thì chỉ một nơi nhận được. Trả về true khi đã xong. */
export async function processEvent(env: Env, db: Db, id: string): Promise<boolean> {
  const source = await db.select({ provider: billingEvents.provider }).from(billingEvents).where(eq(billingEvents.id, id)).get();
  const gateway = source && (await loadGateway(env, db, source.provider));
  return gateway ? processWith(db, gateway, id) : false;
}

const ofScope = (scope: Scope) =>
  and(
    eq(billingEvents.provider, scope.provider),
    eq(billingEvents.environment, scope.environment),
    eq(billingEvents.organizationId, scope.organizationId),
  );

async function processWith(db: Db, gateway: Gateway, id: string): Promise<boolean> {
  const now = new Date();
  const event = await db
    .update(billingEvents)
    .set({ attempts: sql`${billingEvents.attempts} + 1`, lockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(
        eq(billingEvents.id, id),
        ofScope(gateway),
        eq(billingEvents.status, "pending"),
        or(isNull(billingEvents.lockedUntil), lt(billingEvents.lockedUntil, now)),
      ),
    )
    .returning()
    .get();
  if (!event) return false;
  // Chỉ ghi kết quả nếu vẫn giữ khóa của đúng lần này.
  const finish = (values: Partial<Row>) =>
    db
      .update(billingEvents)
      .set({ lockedUntil: null, ...values })
      .where(and(eq(billingEvents.id, id), eq(billingEvents.attempts, event.attempts), eq(billingEvents.status, "pending")));
  try {
    for (const change of await gateway.resolve(event)) {
      await withMissing(db, gateway, () => applyChange(db, gateway, change, event.receivedAt));
    }
    // Hoàn tiền có thể đến trước đơn, lúc xử lý mới đối chiếu được chủ đơn.
    const { data } = z.object({ data: z.unknown() }).parse(JSON.parse(event.body));
    const appId = event.appId ?? (await eventOwner(db, gateway, event.type, data));
    await finish({ appId, status: "processed", processedAt: new Date(), error: null });
    return true;
  } catch (error) {
    if (error instanceof LedgerUnavailable || error instanceof ProviderUnavailable) {
      // Lỗi lắp ráp hoặc thiếu khóa, không phải lỗi của đơn: chờ bao lâu cũng không bỏ.
      await finish({ attempts: event.attempts - 1, error: error.message, nextAttemptAt: new Date(now.getTime() + SETUP_RETRY_MS) });
      return false;
    }
    const unreadable = error instanceof z.ZodError;
    const message = unreadable
      ? `Nội dung sai cấu trúc ở ${error.issues.map(({ path }) => path.join(".")).join(", ")}`.slice(0, 300)
      : describeError(error).slice(0, 300);
    const failed = unreadable || event.attempts >= MAX_ATTEMPTS;
    console.error({ message: "billing event failed", eventId: id, type: event.type, attempts: event.attempts, error: message });
    await finish({
      status: failed ? "failed" : "pending",
      error: message,
      nextAttemptAt: new Date(now.getTime() + backoff(event.attempts)),
    });
    if (failed) {
      await openIssue(db, gateway, {
        key: `event:${id}`,
        kind: "event_failed",
        message: `Không xử lý được sự kiện ${event.type}: ${message}`,
        appId: event.appId,
        eventId: id,
        ...(event.polarId && { polarId: event.polarId }),
      });
    }
    return false;
  }
}

/** Làm tiếp những sự kiện đã đến hạn, cũ trước. */
export async function processDue(env: Env, db: Db, limit = 25): Promise<number> {
  const gateways = await loadGateways(env, db);
  if (!gateways.length) return 0;
  const now = new Date();
  const due = await db
    .select({ id: billingEvents.id, provider: billingEvents.provider })
    .from(billingEvents)
    .where(
      and(
        or(...gateways.map(ofScope)),
        eq(billingEvents.status, "pending"),
        lte(billingEvents.nextAttemptAt, now),
        or(isNull(billingEvents.lockedUntil), lt(billingEvents.lockedUntil, now)),
      ),
    )
    .orderBy(billingEvents.nextAttemptAt)
    .limit(limit);
  let processed = 0;
  for (const { id, provider } of due) {
    const gateway = gateways.find((item) => item.provider === provider);
    if (gateway && (await processWith(db, gateway, id))) processed += 1;
  }
  return processed;
}

/** Nhân sự cho chạy lại một sự kiện đã hỏng hoặc đang chờ. `visible` giới hạn theo app và tài khoản. */
export async function retryEvent(env: Env, db: Db, visible: SQL | undefined, id: string): Promise<void> {
  const row = await db
    .update(billingEvents)
    .set({ status: "pending", attempts: 0, nextAttemptAt: new Date() })
    .where(
      and(
        eq(billingEvents.id, id),
        visible,
        or(isNull(billingEvents.lockedUntil), lt(billingEvents.lockedUntil, new Date())),
        or(eq(billingEvents.status, "failed"), eq(billingEvents.status, "pending")),
      ),
    )
    .returning({ id: billingEvents.id })
    .get();
  if (!row) throw new AppError("conflict", "Sự kiện này đã xử lý xong");
  await processEvent(env, db, id);
}
