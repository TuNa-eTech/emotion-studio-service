import { and, eq, ne, or, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingIssues, billingOrders, type creditLots } from "../../db/schema/index.ts";
import { guard } from "../ledger.ts";
import { paidReversalStatements } from "../paid-credits.ts";
import { parseOrderKey } from "./providers/keys.ts";

/*
 * Credit của đơn đã hoàn tiền nhưng lúc đó đang được giữ hoặc đã tiêu. Khi job trả lại phần đó,
 * nó phải bị thu hồi ngay trong cùng giao dịch, không được dùng lại dù chỉ tới lượt cron kế tiếp.
 */
type Lot = Pick<typeof creditLots.$inferSelect, "accountId" | "source" | "sourceKey">;

/** Phần còn phải thu hồi của lô. Đọc sau phiên bản ví, và ghi kèm `walletGuard` của phiên bản đó. */
export async function owedOn(db: Db, lot: Lot) {
  const key = lot.source === "topup" || lot.source === "pro" ? parseOrderKey(lot.sourceKey) : null;
  if (!key) return null;
  const order = await db
    .select({
      id: billingOrders.id,
      environment: billingOrders.environment,
      appId: billingOrders.appId,
      polarOrderId: billingOrders.polarOrderId,
      target: billingOrders.reversalTarget,
      reversed: billingOrders.reversedCredits,
    })
    .from(billingOrders)
    .where(
      and(
        eq(billingOrders.provider, key.provider),
        eq(billingOrders.environment, key.environment),
        eq(billingOrders.organizationId, key.organizationId),
        eq(billingOrders.polarOrderId, key.polarOrderId),
        eq(billingOrders.fulfillment, "granted"),
      ),
    )
    .get();
  return order && order.target > order.reversed ? order : null;
}

/** Thu hồi `amount` vừa được trả về lô. Ghép sau câu lệnh cộng lại `remaining`. */
export function takeBackStatements(db: Db, lot: Lot, order: NonNullable<Awaited<ReturnType<typeof owedOn>>>, amount: number) {
  const { id, target, reversed } = order;
  return [
    guard(db, sql`EXISTS (SELECT 1 FROM billing_orders WHERE id=${id} AND reversalTarget=${target} AND reversedCredits=${reversed})`),
    ...paidReversalStatements(db, {
      accountId: lot.accountId,
      orderKey: lot.sourceKey,
      // Cùng cách đặt mã với `syncReversal`, nên hai nơi không thể thu cùng một phần hai lần.
      adjustmentKey: `${lot.sourceKey}:adj:${reversed}`,
      amount,
    }),
    db
      .update(billingOrders)
      .set({ reversedCredits: reversed + amount, updatedAt: new Date() })
      .where(eq(billingOrders.id, id)),
  ] as const;
}

const KIND = "credits_unrecovered";
type Debtor = Pick<typeof billingOrders.$inferSelect, "id" | "environment" | "appId" | "polarOrderId">;

/**
 * Lời nhắc cho nhân sự về phần credit đã hoàn tiền mà chưa lấy lại được: mỗi đơn có nhiều nhất một lời nhắc
 * đang mở, luôn ghi số hiện tại. Phải nằm trong batch có khóa ví, với `lot` là số sau khi batch ghi xong.
 * Lời nhắc nhân sự đã bỏ qua thì giữ nguyên; chỉ khi số phải thu đổi mới báo lại.
 */
export function owedNotice(db: Db, order: Debtor, target: number, reversed: number, { spent, held }: { spent: number; held: number }) {
  // Phần đã hết hạn thì khách không còn giữ gì để thu hồi.
  const outstanding = Math.min(Math.max(0, target - reversed), spent + held);
  const key = `order:${order.polarOrderId}:unrecovered:${target}`;
  const state = {
    status: "open" as const,
    message: `Đã hoàn tiền nhưng còn ${outstanding} credit của đơn đã dùng (${spent}) hoặc đang giữ (${held})`,
  };
  return [
    db
      .update(billingIssues)
      .set({
        status: "resolved",
        resolution: outstanding ? "Số tiền hoàn đã đổi" : "Không còn credit phải thu hồi",
        resolvedBy: "system",
        resolvedAt: new Date(),
      })
      .where(
        and(
          eq(billingIssues.orderId, order.id),
          eq(billingIssues.kind, KIND),
          eq(billingIssues.status, "open"),
          outstanding ? ne(billingIssues.key, key) : undefined,
        ),
      ),
    ...(outstanding
      ? [
          db
            .insert(billingIssues)
            .values({
              environment: order.environment,
              key,
              kind: KIND,
              appId: order.appId,
              orderId: order.id,
              polarId: order.polarOrderId,
              ...state,
            })
            .onConflictDoUpdate({
              target: [billingIssues.environment, billingIssues.key],
              set: { ...state, resolution: null, resolvedBy: null, resolvedAt: null },
              setWhere: or(eq(billingIssues.status, "open"), eq(billingIssues.resolvedBy, "system")),
            }),
        ]
      : []),
  ] as const;
}
