import type { WalletReport } from "@app-hub/contracts";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  aiJobs,
  creditAccounts,
  creditEntries,
  creditLots,
  jobAllocations,
  licenses,
  quotaCounters,
  quotaReservations,
  studioAudit,
  user,
} from "../db/schema/index.ts";
import { notFound } from "../lib/errors.ts";
import { bump, guard, stale, walletGuard } from "./ledger.ts";
import { readWallet } from "./studio-access.ts";

interface Page {
  after?: string;
  limit?: number;
}
interface Migration {
  actor: string;
  reason: string;
}

export async function inspectAccess(db: Db, appId: string, userId: string) {
  if (!(await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).get())) throw notFound("tài khoản");
  return (await readWallet(db, appId, userId)).access;
}

async function inspect(db: Db, owner: typeof creditAccounts.$inferSelect, report: WalletReport, apply?: Migration) {
  const { id: accountId, appId } = owner;
  const [entries, jobs, lots, parts, counters, reservations] = await db.batch([
    db
      .select({
        key: creditEntries.key,
        kind: creditEntries.kind,
        amount: creditEntries.amount,
        jobId: creditEntries.jobId,
        hasActor: sql<number>`createdBy IS NOT NULL AND length(createdBy)>0`,
        balanceAfter: creditEntries.balanceAfter,
      })
      .from(creditEntries)
      .where(eq(creditEntries.accountId, accountId))
      .orderBy(asc(sql`rowid`)),
    db
      .select({
        id: aiJobs.id,
        held: aiJobs.heldCredits,
        charged: aiJobs.chargedCredits,
        adjusted: aiJobs.adjustedCredits,
        status: aiJobs.status,
        managed: sql<number>`snapshot IS NOT NULL`,
      })
      .from(aiJobs)
      .where(eq(aiJobs.accountId, accountId)),
    db.select().from(creditLots).where(eq(creditLots.accountId, accountId)),
    db
      .select({ part: jobAllocations })
      .from(jobAllocations)
      .innerJoin(aiJobs, eq(aiJobs.id, jobAllocations.jobId))
      .where(eq(aiJobs.accountId, accountId)),
    db
      .select({ counter: quotaCounters })
      .from(quotaCounters)
      .innerJoin(creditLots, eq(creditLots.id, quotaCounters.lotId))
      .where(eq(creditLots.accountId, accountId)),
    db
      .select({ r: quotaReservations })
      .from(quotaReservations)
      .innerJoin(aiJobs, eq(aiJobs.id, quotaReservations.jobId))
      .where(eq(aiJobs.accountId, accountId)),
  ]);
  const problems = new Set<string>();
  const sourceKey = "legacy:" + accountId;
  const linked = lots.some((lot) => lot.sourceKey === sourceKey);
  let ledger = 0,
    legacy = 0,
    spent = 0,
    held = 0;
  const oldJobs = new Set<string>();
  const journal = new Map(entries.map((e) => [e.key, e]));
  for (const e of entries) {
    ledger += e.amount;
    if (e.balanceAfter !== null) {
      if (ledger !== e.balanceAfter) problems.add("balance_after");
      continue;
    }
    if (e.kind === "grant" && e.hasActor && e.amount > 0 && e.key.startsWith("grant:")) legacy += e.amount;
    else if (e.kind === "hold" && e.jobId && e.key === "hold:" + e.jobId) oldJobs.add(e.jobId);
    else if (e.kind !== "settle" || !e.jobId || e.key !== "settle:" + e.jobId) problems.add("unknown_source");
  }
  const legacyJobs = jobs.filter((job) => oldJobs.has(job.id));
  if (oldJobs.size !== legacyJobs.length) problems.add("orphan_hold");
  for (const job of jobs) {
    const settled = journal.get("settle:" + job.id);
    const open = job.charged === null;
    if (
      journal.get("hold:" + job.id)?.amount !== -job.held ||
      (open ? !!settled : settled?.amount !== job.held - job.charged!) ||
      open === ["failed", "succeeded"].includes(job.status)
    )
      problems.add("job_ledger");
    if (open) report.held += job.held;
    if (!linked && oldJobs.has(job.id)) {
      if (job.managed || job.adjusted || parts.some(({ part: p }) => p.jobId === job.id))
        problems.add("unknown_source");
      if (open) held += job.held;
      else spent += job.charged!;
      continue;
    }
    const allocations = parts.filter(({ part: p }) => p.jobId === job.id).map(({ part: p }) => p);
    if (
      allocations.some((a) => !lots.some((l) => l.id === a.lotId) || (a.charged === null) !== open) ||
      allocations.reduce((s, p) => s + p.held, 0) !== job.held ||
      allocations.reduce((s, p) => s + (p.charged ?? 0) - p.adjusted, 0) !== (job.charged ?? 0) - job.adjusted
    )
      problems.add("job_allocations");
  }
  for (const lot of lots) {
    const a = parts.filter(({ part: p }) => p.lotId === lot.id);
    if (
      a.reduce((s, { part: p }) => s + (p.charged === null ? p.held : 0), 0) !== lot.held ||
      a.reduce((s, { part: p }) => s + (p.charged ?? 0) - p.adjusted, 0) !== lot.spent
    )
      problems.add("lot_usage");
    // Chat là hạn mức tùy chọn. Ba hạn mức ảnh, video và âm thanh luôn phải có.
    if (lot.source === "trial" && counters.filter(({ counter: c }) => c.lotId === lot.id && c.kind !== "chat").length !== 3)
      problems.add("missing_quota");
  }
  for (const { counter: c } of counters) {
    const rs = reservations.filter(({ r }) => r.lotId === c.lotId && r.kind === c.kind);
    if (
      rs.filter(({ r }) => r.state === "held").length !== c.held ||
      rs.filter(({ r }) => r.state === "used").length !== c.used
    )
      problems.add("quota");
  }
  const remainder = linked ? 0 : legacy - spent - held;
  if (remainder < 0 || remainder + lots.reduce((s, l) => s + (l.activated ? l.remaining : 0), 0) !== owner.balance)
    problems.add("lot_balance");
  if (ledger !== owner.balance || !Number.isSafeInteger(ledger)) problems.add("ledger_balance");
  report.balance += owner.balance;
  report.ledger += ledger;
  report.entries += entries.length;
  if (!linked && legacy && !problems.size) {
    report.eligible++;
    if (apply) {
      const id = crypto.randomUUID();
      try {
        // Không ghi thêm credit. Các dòng sổ cũ giữ nguyên, kể cả mã và thời điểm.
        await db.batch([
          walletGuard(db, accountId, owner.revision),
          guard(
            db,
            sql`(SELECT balance FROM credit_accounts WHERE id=${accountId})=${owner.balance}
            AND (SELECT count(*) FROM credit_entries WHERE accountId=${accountId})=${entries.length}`,
          ),
          db
            .insert(creditLots)
            .values({
              id,
              accountId,
              sourceKey,
              source: "manual",
              amount: legacy,
              startsAt: owner.createdAt,
              remaining: remainder,
              held,
              spent,
            }),
          ...legacyJobs.map((job) =>
            db
              .insert(jobAllocations)
              .values({ lotId: id, jobId: job.id, ordinal: 0, held: job.held, charged: job.charged }),
          ),
          bump(db, accountId),
          db.insert(studioAudit).values({ appId, action: "wallet.migrate", subject: accountId, ...apply }),
        ]);
        report.migrated++;
      } catch (error) {
        if (!stale(error)) throw error;
        problems.add("concurrent_write");
      }
    }
  }
  if (problems.size) report.exceptions.push({ accountId, issues: [...problems] });
}

/** Chỉ đọc theo mặc định. Con trỏ ổn định, số liệu license của ứng dụng chỉ xuất ở trang đầu. */
export async function inspectWallets(db: Db, appId: string, page: Page, apply?: Migration): Promise<WalletReport> {
  const limit = page.limit ?? 20;
  const rows = await db
    .select()
    .from(creditAccounts)
    .where(and(eq(creditAccounts.appId, appId), page.after ? gt(creditAccounts.id, page.after) : undefined))
    .orderBy(asc(creditAccounts.id))
    .limit(limit + 1);
  const report: WalletReport = {
    next: rows.length > limit ? rows[limit - 1]!.id : null,
    accounts: Math.min(limit, rows.length),
    balance: 0,
    ledger: 0,
    entries: 0,
    held: 0,
    eligible: 0,
    migrated: 0,
    licenses: { trial: 0, pro: 0, active: 0 },
    exceptions: [],
  };
  if (!page.after) {
    const totals = await db
      .select({
        pro: sql<number>`count(*) FILTER(WHERE plan='pro')`,
        trial: sql<number>`count(*) FILTER(WHERE plan='trial')`,
        active: sql<number>`count(*) FILTER(WHERE status='active' AND (expiresAt IS NULL OR expiresAt>${Date.now()}))`,
      })
      .from(licenses)
      .where(eq(licenses.appId, appId))
      .get();
    if (totals) report.licenses = totals;
  }
  for (const row of rows.slice(0, limit)) await inspect(db, row, report, apply);
  return report;
}
