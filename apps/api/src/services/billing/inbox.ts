import { webhooks } from "@polar-sh/sdk/2026-10";
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.ts";
import { billingEvents, billingOrders } from "../../db/schema/index.ts";
import { AppError, notFound } from "../../lib/errors.ts";
import { applyCheckout, applyDispute, applyOrder, applyRefund, applySubscription, findCheckout, NotReady, openIssue } from "./apply.ts";
import { currentLedger, LedgerUnavailable, runBatch } from "./ledger.ts";
import { PolarCheckout, PolarDispute, PolarEvent, PolarOrder, PolarRefund, PolarSubscription } from "./payloads.ts";
import { holdOnReceipt } from "./pending.ts";
import { describePolarError, polarClient, polarConfig, type PolarConfig, type Scope } from "./polar.ts";

/*
 * Hộp thư sự kiện. Webhook chỉ kiểm tra chữ ký, lưu nguyên văn rồi trả lời; việc áp vào sổ chạy sau.
 * Worker dừng ở bất kỳ đâu thì sự kiện vẫn còn ở trạng thái chờ và lượt quét định kỳ làm tiếp.
 */
type Row = typeof billingEvents.$inferSelect;

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 12;
const LEDGER_RETRY_MS = 5 * 60_000;
const backoff = (attempts: number) => Math.min(2 ** attempts * 30_000, 3_600_000);

const HANDLED = new Set(["order", "subscription", "refund", "dispute", "checkout"]);
const resourceOf = (type: string) => type.split(".")[0] ?? "";

/** Kiểm tra chữ ký trên đúng chuỗi byte nhận được. Trả về mã dòng đã lưu, hoặc null khi sự kiện không liên quan. */
export async function receiveWebhook(env: Env, db: Db, headers: Headers, body: string): Promise<string | null> {
  const config = polarConfig(env);
  if (!config?.webhookSecret) throw notFound("webhook");
  // SDK làm tròn thời gian khi kiểm tra chữ ký. Chỉ chấp nhận giây nguyên đúng như Polar gửi.
  if (!/^[1-9]\d{0,11}$/.test(headers.get("webhook-timestamp") ?? "")) throw new AppError("forbidden", "Chữ ký không hợp lệ");
  try {
    await webhooks.validateEvent(body, Object.fromEntries(headers), config.webhookSecret);
  } catch (error) {
    if (error instanceof webhooks.PolarWebhookVerificationError) throw new AppError("forbidden", "Chữ ký không hợp lệ");
    // SDK kiểm tra chữ ký trước rồi mới tới loại sự kiện, nên tới đây chữ ký đã đúng.
    // SDK 1.0 chưa biết `dispute.*` dù Polar có gửi; không được bỏ các sự kiện đó.
    if (!(error instanceof webhooks.PolarWebhookUnknownTypeError)) throw new AppError("bad_request", "Nội dung không hợp lệ");
    if (error.eventType !== "dispute.created" && error.eventType !== "dispute.updated") return null;
  }
  const event = PolarEvent.safeParse(JSON.parse(body));
  if (!event.success) throw new AppError("bad_request", "Nội dung không hợp lệ");
  const { type, data } = event.data;
  if (!HANDLED.has(resourceOf(type))) return null;
  return storeEvent(db, config, {
    key: headers.get("webhook-id") ?? "",
    source: "webhook",
    type,
    data,
    body,
    signature: headers.get("webhook-signature"),
    signedAt: Number(headers.get("webhook-timestamp")),
  });
}

const WithId = z.object({ id: z.string() });
const CheckoutRef = z.object({
  checkout_id: z.string().nullish(),
  metadata: z.object({ checkout_ref: z.unknown().optional() }).nullish(),
});
const Reference = WithId.extend({
  ...CheckoutRef.shape,
  subscription: CheckoutRef.nullish(),
  customer: z.object({ organization_id: z.string() }).nullish(),
  organization_id: z.string().optional(),
  order_id: z.string().optional(),
});

/** Không suy đoán app theo email, sản phẩm hay appId do bên ngoài gửi. Kể cả sự kiện sai số tiền
 * vẫn có thể hiện trong danh sách cần kiểm tra khi đối chiếu được phiên mua gốc. */
export async function eventOwner(db: Db, scope: Scope, type: string, data: unknown): Promise<string | null> {
  const ref = Reference.safeParse(data).data;
  if (!ref || (ref.customer?.organization_id ?? ref.organization_id) !== scope.organizationId) return null;
  switch (resourceOf(type)) {
    case "refund":
    case "dispute": {
      if (!ref.order_id) return null;
      const order = await db
        .select({ appId: billingOrders.appId })
        .from(billingOrders)
        .where(
          and(
            eq(billingOrders.environment, scope.environment),
            eq(billingOrders.organizationId, scope.organizationId),
            eq(billingOrders.polarOrderId, ref.order_id),
          ),
        )
        .get();
      return order?.appId ?? null;
    }
    case "checkout":
      return (await findCheckout(db, scope, [ref.id], []))?.appId ?? null;
    case "order":
    case "subscription":
      return (
        (
          await findCheckout(
            db,
            scope,
            [ref.checkout_id, ref.subscription?.checkout_id],
            [ref.metadata?.checkout_ref, ref.subscription?.metadata?.checkout_ref],
          )
        )?.appId ?? null
      );
    default:
      return null;
  }
}

export async function storeEvent(
  db: Db,
  { environment, organizationId }: PolarConfig,
  event: Pick<Row, "key" | "source" | "type" | "body"> & { data: unknown; signature?: string | null; signedAt?: number },
): Promise<string> {
  const { data, ...values } = event;
  const byKey = and(eq(billingEvents.environment, environment), eq(billingEvents.key, event.key));
  try {
    const appId = await eventOwner(db, { environment, organizationId }, event.type, data);
    // Lưu và tạm khóa đúng lô liên quan cùng lúc: Worker chết trước khi áp thì credit sắp thu hồi vẫn không dùng được.
    await runBatch(
      db,
      db
        .insert(billingEvents)
        .values({
          environment,
          organizationId,
          appId,
          ...values,
          polarId: WithId.safeParse(data).data?.id ?? null,
          nextAttemptAt: new Date(),
        })
        .onConflictDoNothing(),
      ...holdOnReceipt(db, { environment, organizationId }, currentLedger(), event),
    );
    const row = await db.select({ id: billingEvents.id }).from(billingEvents).where(byKey).get();
    if (!row) throw new Error("event missing after insert");
    return row.id;
  } catch (error) {
    // Lỗi của Drizzle chép cả nội dung sự kiện, có email và địa chỉ của khách. Không để nó ra log.
    throw new Error(`billing event not stored: ${describePolarError(error)}`);
  }
}

async function apply(env: Env, db: Db, config: PolarConfig, event: Row): Promise<void> {
  const { data } = PolarEvent.parse(JSON.parse(event.body));
  switch (resourceOf(event.type)) {
    case "order":
      return withMissing(env, db, config, () => applyOrder(db, config, PolarOrder.parse(data), event.receivedAt));
    case "subscription":
      await applySubscription(db, config, PolarSubscription.parse(data));
      return;
    case "checkout":
      return applyCheckout(db, config, PolarCheckout.parse(data));
    case "refund": {
      const refund = PolarRefund.parse(data);
      return withMissing(env, db, config, () => applyRefund(db, config, refund));
    }
    case "dispute": {
      const dispute = PolarDispute.parse(data);
      return withMissing(env, db, config, () => applyDispute(db, config, dispute));
    }
  }
}

/** Hoàn tiền → đơn → thuê bao là chuỗi dài nhất. */
const MAX_MISSING = 2;

/** Sự kiện đến trước thứ nó dựa vào: hỏi Polar mục còn thiếu, áp mục đó rồi làm lại. */
async function withMissing(env: Env, db: Db, config: PolarConfig, run: () => Promise<void>, left = MAX_MISSING): Promise<void> {
  try {
    await run();
  } catch (error) {
    const client = polarClient(polarConfig(env));
    if (!(error instanceof NotReady) || !client || left === 0) throw error;
    const { resource, id } = error.needs;
    const found = resource === "order" ? await client.orders.get(id) : await client.subscriptions.get(id);
    if (found.id !== id) throw new Error("Polar trả về mục khác với mục đã hỏi");
    if (resource === "order") {
      const order = PolarOrder.parse(found);
      await withMissing(env, db, config, () => applyOrder(db, config, order), left - 1);
    } else await applySubscription(db, config, PolarSubscription.parse(found));
    await run();
  }
}

/** Xử lý một sự kiện. Hai nơi gọi cùng lúc thì chỉ một nơi nhận được. Trả về true khi đã xong. */
export async function processEvent(env: Env, db: Db, id: string): Promise<boolean> {
  const config = polarConfig(env);
  if (!config) return false;
  const now = new Date();
  const event = await db
    .update(billingEvents)
    .set({ attempts: sql`${billingEvents.attempts} + 1`, lockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(
        eq(billingEvents.id, id),
        eq(billingEvents.environment, config.environment),
        eq(billingEvents.organizationId, config.organizationId),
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
    await apply(env, db, config, event);
    // Hoàn tiền có thể đến trước đơn, lúc xử lý mới đối chiếu được chủ đơn.
    const appId = event.appId ?? (await eventOwner(db, config, event.type, PolarEvent.parse(JSON.parse(event.body)).data));
    await finish({ appId, status: "processed", processedAt: new Date(), error: null });
    return true;
  } catch (error) {
    if (error instanceof LedgerUnavailable) {
      // Lỗi lắp ráp, không phải lỗi của đơn: chờ bao lâu cũng không bỏ.
      await finish({ attempts: event.attempts - 1, error: error.message, nextAttemptAt: new Date(now.getTime() + LEDGER_RETRY_MS) });
      return false;
    }
    const unreadable = error instanceof z.ZodError;
    const message = unreadable
      ? `Nội dung sai cấu trúc ở ${error.issues.map(({ path }) => path.join(".")).join(", ")}`.slice(0, 300)
      : describePolarError(error).slice(0, 300);
    const failed = unreadable || event.attempts >= MAX_ATTEMPTS;
    console.error({ message: "billing event failed", eventId: id, type: event.type, attempts: event.attempts, error: message });
    await finish({
      status: failed ? "failed" : "pending",
      error: message,
      nextAttemptAt: new Date(now.getTime() + backoff(event.attempts)),
    });
    if (failed) {
      await openIssue(db, config, {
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
  const config = polarConfig(env);
  if (!config) return 0;
  const now = new Date();
  const due = await db
    .select({ id: billingEvents.id })
    .from(billingEvents)
    .where(
      and(
        eq(billingEvents.environment, config.environment),
        eq(billingEvents.organizationId, config.organizationId),
        eq(billingEvents.status, "pending"),
        lte(billingEvents.nextAttemptAt, now),
        or(isNull(billingEvents.lockedUntil), lt(billingEvents.lockedUntil, now)),
      ),
    )
    .orderBy(billingEvents.nextAttemptAt)
    .limit(limit);
  let processed = 0;
  for (const { id } of due) if (await processEvent(env, db, id)) processed += 1;
  return processed;
}

/** Nhân sự cho chạy lại một sự kiện đã hỏng hoặc đang chờ. */
export async function retryEvent(env: Env, db: Db, appId: string, id: string): Promise<void> {
  const row = await db
    .update(billingEvents)
    .set({ status: "pending", attempts: 0, nextAttemptAt: new Date() })
    .where(
      and(
        eq(billingEvents.id, id),
        eq(billingEvents.appId, appId),
        eq(billingEvents.environment, env.POLAR_ENVIRONMENT),
        eq(billingEvents.organizationId, env.POLAR_ORGANIZATION_ID),
        or(isNull(billingEvents.lockedUntil), lt(billingEvents.lockedUntil, new Date())),
        or(eq(billingEvents.status, "failed"), eq(billingEvents.status, "pending")),
      ),
    )
    .returning({ id: billingEvents.id })
    .get();
  if (!row) throw new AppError("conflict", "Sự kiện này đã xử lý xong");
  await processEvent(env, db, id);
}
