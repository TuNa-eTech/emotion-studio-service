import type { AdjustAiJob, AiJobStatus } from "@app-hub/contracts";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { calculate, refundFor } from "../ai/pricing.ts";
import type { Db } from "../db/client.ts";
import {
  aiJobs,
  creditAccounts,
  creditEntries,
  creditLots,
  jobAllocations,
  mediaSteps,
  providerCalls,
  quotaCounters,
  quotaReservations,
  studioAudit,
} from "../db/schema/index.ts";
import { AppError, notFound } from "../lib/errors.ts";
import { owedNotice, owedOn, takeBackStatements } from "./billing/owed.ts";
import { guard, move, walletGuard, writeConsistently } from "./ledger.ts";
import type { MediaSettlement } from "./media-runtime.ts";
import { expireStatements } from "./studio-access.ts";

type Job = typeof aiJobs.$inferSelect;
type Resolution = { actor: string; reason: string };
type Conclusion = Partial<Pick<Job, "units" | "providerRequestId" | "resultKey" | "error">> & {
  from: AiJobStatus[];
  status: "succeeded" | "failed";
  charged: number;
  settledBy?: string;
  reason?: string;
  outcome?: MediaSettlement["outcome"];
};

async function context(db: Db, jobId: string, appId?: string) {
  const row = await db
    .select({ job: aiJobs, wallet: creditAccounts })
    .from(aiJobs)
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .where(and(eq(aiJobs.id, jobId), appId ? eq(creditAccounts.appId, appId) : undefined))
    .get();
  if (!row) throw notFound("job");
  const parts = await db
    .select({ lot: creditLots, allocation: jobAllocations })
    .from(jobAllocations)
    .innerJoin(creditLots, eq(creditLots.id, jobAllocations.lotId))
    .where(and(eq(jobAllocations.jobId, jobId), eq(creditLots.accountId, row.wallet.id)))
    .orderBy(asc(jobAllocations.ordinal));
  if ((row.job.snapshot || parts.length) && parts.reduce((s, p) => s + p.allocation.held, 0) !== row.job.heldCredits) {
    throw new AppError("invalid_state", "Phân bổ credit chưa khớp");
  }
  const reservation = await db.select().from(quotaReservations).where(eq(quotaReservations.jobId, jobId)).get();
  if (parts.some(({ lot }) => lot.source === "trial") && !reservation)
    throw new AppError("invalid_state", "Thiếu lượt đã giữ");
  return { ...row, parts, reservation };
}

type Context = Awaited<ReturnType<typeof context>>;
function quota(db: Db, ctx: Context, release: boolean, adjustment = false) {
  const r = ctx.reservation;
  if (!r || (adjustment && !release)) return [];
  const from = adjustment ? "used" : "held";
  const state = release ? "released" : "used";
  return [
    guard(
      db,
      sql`EXISTS (SELECT 1 FROM quota_reservations WHERE jobId=${r.jobId} AND state=${from})
      AND EXISTS (SELECT 1 FROM quota_counters WHERE lotId=${r.lotId} AND kind=${r.kind})`,
    ),
    db.update(quotaReservations).set({ state }).where(eq(quotaReservations.jobId, r.jobId)),
    db
      .update(quotaCounters)
      .set({ held: sql`held-${adjustment ? 0 : 1}`, used: sql`used+${adjustment ? -1 : release ? 0 : 1}` })
      .where(and(eq(quotaCounters.lotId, r.lotId), eq(quotaCounters.kind, r.kind))),
  ];
}

const expired = (lot: typeof creditLots.$inferSelect) =>
  Math.min(lot.expiresAt?.getTime() ?? Infinity, lot.revokedAt?.getTime() ?? Infinity) <= Date.now();

/**
 * Phần vừa trả về lô: trả nợ cho đơn đã hoàn tiền trước, lô đã hết hạn thì phần còn lại hết hạn theo.
 * `after` là số đã dùng và đang giữ của lô sau lần này; đơn còn nợ thì lời nhắc cho nhân sự đổi theo.
 */
async function giveBack(
  db: Db,
  lot: typeof creditLots.$inferSelect,
  amount: number,
  after: { spent: number; held: number },
  key: string,
  jobId: string,
) {
  const owed = await owedOn(db, lot);
  const taken = owed ? Math.min(amount, owed.target - owed.reversed) : 0;
  const rest = amount - taken;
  return [
    ...(owed && taken ? takeBackStatements(db, lot, owed, taken) : []),
    ...(owed ? owedNotice(db, owed, owed.target, owed.reversed + taken, after) : []),
    ...(rest && expired(lot) ? expireStatements(db, lot, rest, key, jobId) : []),
  ];
}

/** Thu lần lượt từ đúng các lô ban đầu. Hoàn trước rồi ghi hết hạn riêng, không tăng kỳ kế tiếp. */
export function settle(db: Db, original: Job, input: Conclusion): Promise<boolean> {
  return writeConsistently(async () => {
    const ctx = await context(db, original.id);
    const { wallet, job, parts } = ctx;
    const { from, charged, settledBy, reason, outcome, ...usage } = input;
    if (!from.includes(job.status) || job.chargedCredits !== null) return false;
    if (!Number.isSafeInteger(charged) || charged < 0 || charged > job.heldCredits)
      throw new AppError("invalid_state", "Số thu không hợp lệ");
    const jobId = job.id,
      accountId = wallet.id;
    let left = charged;
    const movements = [];
    for (const { lot, allocation } of parts) {
      const amount = Math.min(left, allocation.held);
      left -= amount;
      const returned = allocation.held - amount;
      movements.push(
        db
          .update(jobAllocations)
          .set({ charged: amount })
          .where(and(eq(jobAllocations.jobId, jobId), eq(jobAllocations.lotId, lot.id))),
        db
          .update(creditLots)
          .set({
            held: sql`held-${allocation.held}`,
            spent: sql`spent+${amount}`,
            remaining: sql`remaining+${returned}`,
          })
          .where(eq(creditLots.id, lot.id)),
      );
      const after = { spent: lot.spent + amount, held: lot.held - allocation.held };
      movements.push(...(await giveBack(db, lot, returned, after, "expired-return:" + jobId + ":" + lot.id, jobId)));
    }
    const isOpen = and(eq(aiJobs.id, jobId), inArray(aiJobs.status, from));
    await db.batch([
      walletGuard(db, accountId, wallet.revision),
      guard(db, sql`EXISTS (SELECT 1 FROM ai_jobs WHERE ${isOpen} AND chargedCredits IS NULL)`),
      ...move(db, {
        accountId,
        jobId,
        key: "settle:" + jobId,
        kind: "settle",
        amount: job.heldCredits - charged,
        actor: settledBy,
      }),
      ...movements,
      ...quota(db, ctx, usage.status === "failed" && charged === 0),
      ...(reason && settledBy
        ? [
            db
              .insert(studioAudit)
              .values({
                appId: wallet.appId,
                subject: jobId,
                reason,
                actor: settledBy,
                action: "job.resolve." + outcome,
              }),
          ]
        : []),
      db
        .update(aiJobs)
        .set({ ...usage, chargedCredits: charged, finishedAt: new Date() })
        .where(isOpen),
      // Chốt ví và nhả suất đồng thời trong cùng giao dịch. Không chờ lịch
      // quét khi CMS đối soát hoặc Worker dừng ngay sau khi chốt.
      ...(outcome && job.snapshot && !job.snapshot.agent
        ? [
            db.update(providerCalls).set({ closedAt: new Date() }).where(eq(providerCalls.jobId, jobId)),
            db.update(mediaSteps).set({ phase: "done", lease: null, nextAt: null, outcome }).where(eq(mediaSteps.jobId, jobId)),
          ]
        : []),
    ]);
    return true;
  });
}

export async function settleManagedJob(db: Db, input: MediaSettlement, review?: Resolution) {
  const job = await db.select().from(aiJobs).where(eq(aiJobs.id, input.jobId)).get();
  if (!job?.snapshot || job.snapshot.agent) throw notFound("job");
  if (job.chargedCredits !== null) return false;
  const s = job.snapshot;
  const delivered = input.outcome === "success";
  const lost = input.outcome === "undelivered";
  if (lost && (s.refundPercent !== 100 || job.request.capability !== "speech.generate.v1" || job.resultKey || job.providerRequestId)) {
    throw new AppError("invalid_state", "Không thể tự chốt giọng đọc");
  }
  if (delivered && !input.resultKey) throw new AppError("invalid_state", "Chưa xác minh kết quả");
  const units = input.units ?? job.units ?? s.units;
  if (!Number.isSafeInteger(units) || units < 0) throw new AppError("invalid_state", "Lượng sử dụng không hợp lệ");
  const actual = calculate(s.price, s.formula, s.creditsPerUsd, Math.min(units, s.units)).credits;
  const charge = Math.min(actual, job.heldCredits);
  const charged = delivered
    ? charge
    : input.outcome === "billed_failure"
      ? charge - refundFor(charge, s.refundPercent)
      : 0;
  return settle(db, job, {
    from: review
      ? ["needs_review"]
      : input.outcome === "unsubmitted"
        ? ["queued", "running", "needs_review"]
        : ["running", "needs_review"],
    status: delivered ? "succeeded" : "failed",
    charged,
    resultKey: delivered ? input.resultKey : null,
    units,
    providerRequestId: input.providerRequestId ?? job.providerRequestId,
    settledBy: review?.actor,
    reason: review?.reason,
    outcome: input.outcome,
    error: delivered ? null : lost ? "Không nhận được âm thanh. Đã nhả credit, chưa xác định phí nhà cung cấp." : "Không giao được kết quả",
  });
}

/** Điều chỉnh bù từ nguồn đã thu sau cùng. Giữ nguyên số thu ban đầu để kiểm toán. */
export function adjustJob(db: Db, appId: string, jobId: string, actor: string, input: AdjustAiJob) {
  return writeConsistently(async () => {
    const ctx = await context(db, jobId, appId);
    const { wallet, job, parts } = ctx;
    const accountId = wallet.id,
      key = "adjust:" + accountId + ":" + input.requestKey;
    const existing = await db.select().from(creditEntries).where(eq(creditEntries.key, key)).get();
    if (existing) {
      if (existing.jobId !== jobId || existing.amount !== input.amount)
        throw new AppError("request_key_conflict", "Mã điều chỉnh đã dùng");
      return;
    }
    const net = (job.chargedCredits ?? 0) - job.adjustedCredits;
    if (input.amount > net || !parts.length)
      throw new AppError("invalid_state", "Số hoàn vượt số đã thu hoặc chưa có phân bổ");
    let left = input.amount;
    const changes = [];
    for (const { allocation, lot } of parts.reverse()) {
      const amount = Math.min(left, (allocation.charged ?? 0) - allocation.adjusted);
      if (!amount) continue;
      left -= amount;
      changes.push(
        db
          .update(jobAllocations)
          .set({ adjusted: sql`adjusted+${amount}` })
          .where(and(eq(jobAllocations.jobId, jobId), eq(jobAllocations.lotId, lot.id))),
        db
          .update(creditLots)
          .set({ spent: sql`spent-${amount}`, remaining: sql`remaining+${amount}` })
          .where(eq(creditLots.id, lot.id)),
      );
      const after = { spent: lot.spent - amount, held: lot.held };
      changes.push(...(await giveBack(db, lot, amount, after, key + ":" + lot.id, jobId)));
    }
    if (left) throw new AppError("invalid_state", "Phân bổ credit chưa khớp");
    await db.batch([
      walletGuard(db, accountId, wallet.revision),
      ...move(db, { accountId, jobId, key, kind: "adjustment", amount: input.amount, actor }),
      ...changes,
      ...quota(db, ctx, !job.snapshot?.agent && input.amount === net, true),
      db.insert(studioAudit).values({ appId, actor, subject: jobId, action: key, reason: input.reason }),
      db
        .update(aiJobs)
        .set({ adjustedCredits: sql`adjustedCredits+${input.amount}` })
        .where(eq(aiJobs.id, jobId)),
    ]);
  });
}
