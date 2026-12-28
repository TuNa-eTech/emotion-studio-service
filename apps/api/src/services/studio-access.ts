import { funding } from "./wallet-funding.ts";
import { inAudience } from "./studio-audience.ts";
import { AiKind, type AiAccess, type AiQuota, type CreditBalance } from "@app-hub/contracts";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import {
  aiJobs,
  creditAccounts,
  creditEntries,
  creditLots,
  jobAllocations,
  quotaCounters,
  quotaReservations,
} from "../db/schema/index.ts";
import { AppError } from "../lib/errors.ts";
import { ensureAccount } from "./credits.ts";
import { constraintNamed, guard, insufficient, move, walletGuard, writeConsistently } from "./ledger.ts";
import { getEntitlement } from "./licenses.ts";
import { catalogFor } from "./studio-config.ts";
import { currentVersion, published } from "./studio-versions.ts";

type Lot = typeof creditLots.$inferSelect;
const sum = (lots: Lot[], key: "held" | "remaining" | "expired") => lots.reduce((s, l) => s + l[key], 0);
const effectiveEnd = (lot: Lot) => Math.min(lot.expiresAt?.getTime() ?? Infinity, lot.revokedAt?.getTime() ?? Infinity);
export const dbTime = sql`CAST((julianday('now') - 2440587.5)*86400000 AS INTEGER)`;

function planCondition(appId: string, userId: string, accountId: string, plan: AiAccess["plan"], at = dbTime) {
  const manual = (name: string) => sql`EXISTS(SELECT 1 FROM licenses WHERE appId=${appId} AND userId=${userId}
    AND status='active' AND plan=${name} AND (expiresAt IS NULL OR expiresAt>${at}))`;
  const pro = sql`(${manual("pro")} OR EXISTS(SELECT 1 FROM credit_lots WHERE accountId=${accountId}
    AND source='pro' AND startsAt<=${at} AND expiresAt>${at} AND (revokedAt IS NULL OR revokedAt>${at})))`;
  if (plan === "pro") return pro;
  return plan === "trial" ? sql`NOT ${pro} AND ${manual("trial")}` : sql`NOT ${pro} AND NOT ${manual("trial")}`;
}

export function expireStatements(db: Db, lot: Lot, amount: number, key: string, jobId?: string) {
  return [
    db
      .update(creditLots)
      .set({ remaining: sql`remaining-${amount}`, expired: sql`expired+${amount}` })
      .where(eq(creditLots.id, lot.id)),
    ...move(db, { accountId: lot.accountId, lotId: lot.id, key, kind: "expire", amount: -amount, jobId }),
  ] as const;
}

/** Nguồn cấp duy nhất theo tháng. Tắt tính năng không sửa kỳ và không làm mới lượt. */
async function syncPeriods(db: Db, appId: string, userId: string, asOf?: Date) {
  const account = await ensureAccount(db, appId, userId);
  // Đọc mốc thời gian sau phiên bản ví, tránh bỏ qua lô vừa nạp khi chờ D1.
  const now = asOf ?? new Date();
  const { active, plan: kind, expiresAt } = await getEntitlement(db, appId, userId, now);
  const plan = active && kind ? kind : "free";
  const trial = await published(db, appId, "trial");
  const policy = trial?.settings.scope === "trial" ? trial.settings.value : null;
  const lots = await db
    .select()
    .from(creditLots)
    .where(eq(creditLots.accountId, account.id))
    .orderBy(asc(creditLots.startsAt), asc(creditLots.createdAt), asc(creditLots.id));
  const year = now.getUTCFullYear(),
    month = now.getUTCMonth();
  const first = Date.UTC(year, month, 1),
    next = Date.UTC(year, month + 1, 1);
  const key = "trial:" + account.id + ":" + first;
  const trialLot = lots.find((l) => l.sourceKey === key);
  const condition = planCondition(appId, userId, account.id, plan);
  const check = [
    walletGuard(db, account.id, account.revision),
    guard(db, sql`(${condition}) AND ${currentVersion(appId, "trial", trial?.id ?? null)}`),
  ] as const;
  const actions = [];
  for (const lot of lots) {
    if (lot.startsAt > now) continue;
    if (!lot.activated) {
      actions.push(
        db.update(creditLots).set({ activated: true }).where(eq(creditLots.id, lot.id)),
        ...move(db, {
          accountId: account.id,
          key: "paid:" + lot.sourceKey,
          lotId: lot.id,
          kind: "grant",
          amount: lot.remaining,
        }),
      );
    }
    const endTrial = lot.source === "trial" && plan !== "trial" && !lot.revokedAt;
    if (endTrial) actions.push(db.update(creditLots).set({ revokedAt: now }).where(eq(creditLots.id, lot.id)));
    if (lot.remaining && (effectiveEnd(lot) <= now.getTime() || endTrial)) {
      actions.push(...expireStatements(db, lot, lot.remaining, "expire:" + lot.id));
    }
  }
  if (plan === "trial" && policy?.enabled && !trialLot) {
    const id = crypto.randomUUID();
    const end = Math.min(next, expiresAt ? Date.parse(expiresAt) : Infinity);
    actions.push(
      db
        .insert(creditLots)
        .values({
          id,
          accountId: account.id,
          source: "trial",
          sourceKey: key,
          startsAt: new Date(first),
          expiresAt: new Date(end),
          remaining: policy.credits,
          amount: policy.credits,
          offerVersion: trial?.id,
        }),
      ...move(db, { accountId: account.id, lotId: id, amount: policy.credits, key, kind: "grant" }),
      db
        .insert(quotaCounters)
        .values(
          AiKind.options
            .filter((k) => k !== "chat" || (policy.limits.chat ?? 0) > 0)
            .map((kind) => ({ lotId: id, kind, maximum: policy.limits[kind] ?? 0 })),
        ),
    );
  }
  if (actions.length) {
    const bound = planCondition(appId, userId, account.id, plan, sql`${now.getTime()}`);
    await db.batch([
      check[0],
      guard(db, sql`(${bound}) AND ${currentVersion(appId, "trial", trial?.id ?? null)}`),
      ...actions,
    ]);
    return null;
  }
  const catalog = await published(db, appId, "catalog");
  const ready =
    catalog?.settings.scope === "catalog" && catalog.settings.value.enabled && inAudience(catalog.settings.value, userId);
  const valid = lots.filter((lot) => lot.activated && lot.startsAt <= now && effectiveEnd(lot) > now.getTime());
  const open = valid.filter((lot) => !lot.frozen);
  const pro = open.filter((l) => l.source === "pro").sort((a, b) => effectiveEnd(a) - effectiveEnd(b));
  const manual = open.filter((l) => l.source === "manual");
  const topups = open.filter((l) => l.source === "topup");
  const eligible =
    plan === "pro"
      ? [...pro, ...manual, ...topups]
      : plan === "trial" && policy?.enabled
        ? [...open.filter((l) => l.sourceKey === key), ...manual]
        : manual;
  const quotas: AiQuota[] = [];
  let periodEnd = plan === "free" ? null : expiresAt;
  if (plan === "trial" && trialLot) {
    periodEnd = new Date(effectiveEnd(trialLot)).toISOString();
    const counters = await db.select().from(quotaCounters).where(eq(quotaCounters.lotId, trialLot.id));
    if (!counters.some((c) => c.kind === "chat")) {
      const maximum = policy?.limits.chat ?? 0;
      if (maximum > 0 && policy?.enabled && valid.includes(trialLot)) {
        await db.batch([
          ...check,
          db.insert(quotaCounters).values({ lotId: trialLot.id, kind: "chat", maximum }).onConflictDoNothing(),
        ]);
        return null;
      }
    }
    for (const c of counters)
      quotas.push({
        kind: c.kind,
        limit: c.maximum,
        used: c.used,
        held: c.held,
        resetsAt: !expiresAt || Date.parse(expiresAt) > next ? new Date(next).toISOString() : null,
      });
  }
  const remainder = sum(
    lots.filter((l) => l.activated),
    "remaining",
  );
  const openJobs = await db
    .select({ held: sql<number>`coalesce(sum(${aiJobs.heldCredits}),0)` })
    .from(aiJobs)
    .where(and(eq(aiJobs.accountId, account.id), isNull(aiJobs.chargedCredits)))
    .get();
  const heldCredits = openJobs?.held ?? 0;
  const journal = await db
    .select({
      total: sql<number>`coalesce(sum(amount),0)`,
      legacy: sql<number>`count(*) FILTER (WHERE balanceAfter IS NULL)`,
    })
    .from(creditEntries)
    .where(eq(creditEntries.accountId, account.id))
    .get();
  const linked = !journal?.legacy || lots.some((l) => l.sourceKey === "legacy:" + account.id);
  const verified =
    linked && journal?.total === account.balance && account.balance === remainder && sum(lots, "held") === heldCredits;
  const availableCredits = verified ? sum(eligible, "remaining") : 0;
  const trialEnabled = !!policy?.enabled && !!trialLot && open.includes(trialLot);
  const manualCredits = sum(manual, "remaining");
  const access: AiAccess = {
    plan,
    enabled: verified && ready && (manualCredits > 0 || plan === "pro" || (plan === "trial" && trialEnabled)),
    availableCredits,
    periodCredits: sum(
      eligible.filter((l) => l.source === "pro" || l.source === "trial"),
      "remaining",
    ),
    topUpCredits: sum(
      valid.filter((l) => l.source === "topup"),
      "remaining",
    ),
    manualCredits,
    hasPolarCredits: lots.some((lot) => lot.source === "pro" || lot.source === "topup"),
    lockedCredits: Math.max(0, account.balance - availableCredits),
    expiredCredits: sum(lots, "expired"),
    periodEnd,
    heldCredits,
    quotas,
  };
  return { account, appId, userId, access, verified, trialEnabled, trialLot, manual, eligible, check, catalog };
}

export async function readWallet(db: Db, appId: string, userId: string, now?: Date) {
  return writeConsistently(async () => {
    for (let i = 0; i < 4; i++) {
      const wallet = await syncPeriods(db, appId, userId, now);
      if (!wallet) continue;
      const current = await db
        .select({ revision: creditAccounts.revision })
        .from(creditAccounts)
        .where(eq(creditAccounts.id, wallet.account.id))
        .get();
      if (wallet.account.revision === current?.revision) return wallet;
    }
    throw new AppError("conflict", "Ví thay đổi liên tục, hãy kiểm tra lại");
  });
}

export type Wallet = Awaited<ReturnType<typeof readWallet>>;

export function checkPlan(w: Wallet) {
  if (!w.access.manualCredits) {
    if (w.access.plan === "free") throw new AppError("plan_required", "Cần credit cấp tay hoặc gói Pro, Trial còn hiệu lực");
    if (w.access.plan === "trial" && !w.trialEnabled) throw new AppError("trial_disabled", "Dùng thử AI đang khóa");
  }
  if (!w.access.enabled) throw new AppError("service_paused", "Dịch vụ AI đang tạm dừng");
}

export async function publicAccess(env: Env, db: Db, appId: string, userId: string) {
  const { access } = await readWallet(db, appId, userId);
  if (access.enabled && !(await catalogFor(env, db, appId, userId)).items.length) return { ...access, enabled: false };
  return access;
}

export async function requireAiAccess(db: Db, appId: string, userId: string, env?: Env) {
  const w = await readWallet(db, appId, userId);
  checkPlan(w);
  if (env && !(await catalogFor(env, db, appId, userId)).items.length)
    throw new AppError("service_paused", "Chưa có chức năng AI khả dụng");
  return w.access;
}

export async function publicBalance(env: Env, db: Db, appId: string, userId: string): Promise<CreditBalance> {
  const { access, account, verified, catalog } = await readWallet(db, appId, userId);
  // Ứng dụng cũ chỉ đọc trường balance, kể cả khi ví còn chờ đối soát.
  if (!catalog && !access.topUpCredits && !access.periodCredits && !access.quotas.length && !access.expiredCredits) {
    return { balance: account.balance };
  }
  const enabled = access.enabled && (await catalogFor(env, db, appId, userId)).items.length > 0;
  return { ...access, enabled, balance: verified ? access.availableCredits : account.balance };
}

export function checkFunds(w: Wallet, kind: AiKind, amount: number) {
  const funds = funding(w, kind);
  if (w.access.plan === "trial" && !w.access.manualCredits) {
    if (!funds.quota) throw new AppError("invalid_state", "Không tìm thấy hạn mức");
    if (funds.quota.held + funds.quota.used >= funds.quota.limit)
      throw new AppError("trial_quota_exhausted", "Đã hết lượt dùng thử", funds.quota);
  }
  if (amount > funds.available) throw insufficient(amount, funds.available);
  return funds;
}

export function reserve(db: Db, w: Wallet, jobId: string, amount: number, kind: AiKind, legacy = false) {
  const statements = [];
  let remaining = amount;
  let ordinal = 0;
  const funds = funding(w, kind);
  const candidates = legacy ? w.manual : funds.lots;
  for (const lot of candidates) {
    if (remaining <= 0 || lot.remaining <= 0) continue;
    const held = Math.min(remaining, lot.remaining);
    statements.push(
      guard(
        db,
        sql`EXISTS (SELECT 1 FROM credit_lots WHERE id=${lot.id} AND accountId=${w.account.id}
      AND activated=1 AND frozen=0 AND remaining>=${held} AND startsAt<=${dbTime}
      AND (expiresAt IS NULL OR expiresAt>${dbTime}) AND (revokedAt IS NULL OR revokedAt>${dbTime}))`,
      ),
      db
        .update(creditLots)
        .set({ remaining: sql`remaining-${held}`, held: sql`held+${held}` })
        .where(eq(creditLots.id, lot.id)),
      db.insert(jobAllocations).values({ jobId, lotId: lot.id, held, ordinal: ordinal++ }),
    );
    remaining -= held;
  }
  if (remaining) throw insufficient(amount, amount - remaining);
  if (!legacy && funds.trial && w.trialLot) {
    const lotId = w.trialLot.id;
    statements.push(
      db
        .update(quotaCounters)
        .set({ held: sql`held+1` })
        .where(sql`lotId=${lotId} AND kind=${kind}`),
      guard(db, sql`changes()=1`),
      db.insert(quotaReservations).values({ jobId, lotId, kind, state: "held" }),
    );
  }
  return [
    ...w.check,
    ...statements,
    ...move(db, { accountId: w.account.id, key: "hold:" + jobId, jobId, kind: "hold", amount: -amount }),
  ];
}

export const admissionRace = (error: unknown) => constraintNamed(error, "quota_capacity", "studio_stale");

/** Quét giới hạn số ví. Đọc và giữ vẫn tự kiểm tra kỳ nếu lịch dọn bị trễ. */
export async function sweepWallets(db: Db) {
  const rows = await db
    .selectDistinct({ appId: creditAccounts.appId, userId: creditAccounts.userId })
    .from(creditLots)
    .innerJoin(creditAccounts, eq(creditAccounts.id, creditLots.accountId))
    .where(
      sql`(activated=0 AND startsAt<=${Date.now()}) OR (remaining>0 AND (expiresAt<=${Date.now()} OR revokedAt<=${Date.now()}))`,
    )
    .limit(20);
  for (const row of rows) await readWallet(db, row.appId, row.userId);
}
