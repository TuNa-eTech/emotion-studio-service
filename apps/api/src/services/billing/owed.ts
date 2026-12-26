import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingIssues, billingOrders, type creditLots } from "../../db/schema/index.ts";
import { guard } from "../ledger.ts";
import { paidReversalStatements } from "../paid-credits.ts";
import { parseOrderKey } from "./polar.ts";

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
    .select({ id: billingOrders.id, target: billingOrders.reversalTarget, reversed: billingOrders.reversedCredits })
    .from(billingOrders)
    .where(
      and(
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
    ...(reversed + amount >= target
      ? [
          db
            .update(billingIssues)
            .set({ status: "resolved", resolution: "Đã thu hồi đủ credit", resolvedBy: "system", resolvedAt: new Date() })
            .where(and(eq(billingIssues.orderId, id), eq(billingIssues.kind, "credits_unrecovered"), eq(billingIssues.status, "open"))),
        ]
      : []),
  ] as const;
}
