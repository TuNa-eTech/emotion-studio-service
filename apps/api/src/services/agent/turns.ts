import { withinDay } from "./daily.ts";
import type { AgentCall, AgentTurn, AgentUsage, AgentFailure, FinishTurn, OpenTurn } from "@app-hub/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { agentCalls, agentTurns, aiJobs, creditAccounts, type JobSnapshot } from "../../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../../lib/errors.ts";
import { lookupJob } from "../admission.ts";
import { guard, stale } from "../ledger.ts";
import { readWallet, reserve, checkFunds, dbTime } from "../studio-access.ts";
import { currentVersion, defaults } from "../studio-versions.ts";
import { settle } from "../settlement.ts";
import { capability, config, plan, paused, sameTarget, type Owner } from "./config.ts";
import { budget, charge, micros, unit, units, type Frozen } from "./price.ts";

const HOUR_MS = 60 * 60 * 1000;

const TURN_IDLE_MS = HOUR_MS;
const ABANDONED_CALL_MS = 15 * 60 * 1000;
const SWEEP_LIMIT = 100;
const SWEEP_MS = 20_000;
const MAX_CALLS = 60;
const WALLET_ATTEMPTS = 8;
const WRITE_ATTEMPTS = 3;
const WRITE_PAUSE_MS = 50;
const MIN_HOLD_DIVISOR = 5;

const expiry = () => new Date(Date.now() + TURN_IDLE_MS);
const duplicate = () => new AppError("request_key_conflict", "Mã yêu cầu đã dùng");
const closed = () => new AppError("turn_closed", "Lượt trò chuyện đã đóng");
const many = () => new AppError("rate_limited", "Đã đạt giới hạn lượt trò chuyện hoặc số lần gọi");
async function read(db: Db, id: string, owner?: Owner) {
  const row = await db
    .select({ job: aiJobs, t: agentTurns })
    .from(agentTurns)
    .innerJoin(aiJobs, eq(aiJobs.id, agentTurns.jobId))
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .where(
      and(
        eq(agentTurns.jobId, id),
        owner && eq(creditAccounts.appId, owner.appId),
        owner && eq(creditAccounts.userId, owner.userId),
      ),
    )
    .get();
  if (!row?.job.snapshot?.agent) throw notFound("lượt trò chuyện");
  const { job, t } = row;
  const s = job.snapshot as Frozen;
  const calls = await db.select().from(agentCalls).where(eq(agentCalls.jobId, id)).orderBy(agentCalls.ordinal);
  const billed = calls.filter((c) => c.billed);
  const spent = billed.reduce((n, c) => n + units(s, c), 0n);
  const turn: AgentTurn = {
    id,
    model: s.agent.id,
    effort: s.agent.effort,
    feature: t.feature,
    status: job.chargedCredits !== null ? "settled" : t.closingAt ? "closing" : "open",
    ceilingCredits: t.ceilingCredits,
    heldCredits: job.heldCredits,
    usedCredits: Math.min(job.heldCredits, charge(s, spent)),
    chargedCredits: job.chargedCredits,
    calls: calls.length,
    estimated: billed.some((c) => c.estimated),
    createdAt: job.createdAt.toISOString(),
    expiresAt: t.expiresAt.toISOString(),
  };
  return { job, t, s, calls, spent, turn };
}

/** Một khóa mở lượt chỉ giữ tiền một lần, kể cả khi ứng dụng gửi lại sau khi mất phản hồi. */
export async function openTurn(env: Env, db: Db, o: Owner, input: OpenTurn) {
  const { requestKey, ...choice } = input;
  const existing = async () => {
    const row = await lookupJob(db, o, requestKey);
    if (!row) return;
    if (!row.job.snapshot?.agent || JSON.stringify(row.job.request.input) !== JSON.stringify(choice)) throw duplicate();
    return (await read(db, row.job.id, o)).turn;
  };
  for (let i = 0; i < WALLET_ATTEMPTS; i++) {
    const prev = await existing();
    if (prev) return prev;
    const w = await readWallet(db, o.appId, o.userId);
    try {
      const tier = plan(w);
      const cfg = await config(env, db, o, input.model);
      const { m, provider, valid } = cfg.active[0]!;
      if (input.effort && !m.efforts.includes(input.effort))
        throw new AppError("unsupported_options", "Mức suy nghĩ không khả dụng");
      // Kiểm tra trước để báo đúng số thiếu, rồi reserve kiểm tra lại từng lô trong batch vì ví có thể vừa đổi.
      const funds = checkFunds(w, "chat", Math.ceil(m.ceilingCredits / MIN_HOLD_DIVISOR));
      const catalog = w.catalog?.settings ?? defaults("catalog");
      if (catalog.scope !== "catalog") throw paused();
      const heldCredits = Math.min(m.ceilingCredits, funds.available);
      const id = crypto.randomUUID();
      const accountId = w.account.id;
      // Snapshot chốt giá và đích gọi suốt lượt, đồng thời ngăn cron audio nhận nhầm job.
      const snapshot: JobSnapshot = {
        version: cfg.id,
        agent: { ...m, effort: input.effort },
        model: m.model,
        provider,
        providerAccountId: m.providerAccountId,
        price: unit,
        formula: cfg.s.formula ?? catalog.value.formula,
        creditsPerUsd: catalog.value.creditsPerUsd,
        plan: tier,
        manualOnly: funds.manualOnly,
        quality: m.id,
        digest: capability,
        units: 0,
        estimatedMicros: null,
        refundPercent: 100,
        refundSource: "default",
      };
      const count = sql`(SELECT count(*) FROM agent_turns t JOIN ai_jobs j ON j.id=t.jobId WHERE j.accountId=${accountId} AND j.chargedCredits IS NULL)`;
      try {
        await db.batch([
          // Chốt phiên bản và số lượt ngay khi giữ tiền để hai yêu cầu song song không vượt giới hạn.
          guard(
            db,
            sql`${cfg.valid} AND ${valid} AND ${currentVersion(o.appId, "catalog", w.catalog?.id ?? null)} AND ${count}<${cfg.s.maxOpenTurns}`,
          ),
          db.insert(aiJobs).values({
            id,
            requestKey,
            accountId,
            provider,
            request: sql`${JSON.stringify({ capability, input: choice })}`,
            snapshot,
            status: "running",
            startedAt: new Date(),
            creditsPer1000: 0,
            heldCredits,
          }),
          db
            .insert(agentTurns)
            .values({ jobId: id, feature: input.feature, ceilingCredits: m.ceilingCredits, expiresAt: expiry() }),
          ...reserve(db, w, id, heldCredits, "chat"),
        ]);
      } catch (e) {
        if (!stale(e)) throw e;
        const state = await db
          .select({ n: count.mapWith(Number), revision: creditAccounts.revision })
          .from(creditAccounts)
          .where(eq(creditAccounts.id, accountId))
          .get();
        if (state?.revision !== w.account.revision) continue;
        if (state.n >= cfg.s.maxOpenTurns) throw many();
        throw paused();
      }
      return (await read(db, id, o)).turn;
    } catch (e) {
      const winner = await existing();
      if (winner) return winner;
      throw e;
    }
  }
  throw new AppError("conflict", "Ví thay đổi liên tục");
}

/** Ứng dụng cần biết lần gọi đã tính tiền chưa sau khi mất stream mà không phải lưu nội dung. */
export async function callStatus(db: Db, o: Owner, id: string, key: string) {
  const { turn, calls } = await read(db, id, o);
  const call = calls.find((c) => c.key === key);
  if (!call) throw notFound("lần gọi");
  return { key, status: call.status, billed: call.billed, turn };
}
function available(row: Awaited<ReturnType<typeof read>>, key: string) {
  if (row.calls.some((c) => c.key === key)) throw duplicate();
  if (row.turn.status !== "open" || row.t.expiresAt.getTime() <= Date.now()) throw closed();
  if (row.calls.some((c) => c.status === "running")) throw new AppError("conflict", "Lần gọi trước chưa xong");
  if (row.calls.length >= MAX_CALLS) throw many();
}

/** Ghi khóa và dự phòng trước khi gửi để không gọi trùng hoặc dùng chung phần ngân sách cuối ngày. */
export async function admitCall(env: Env, db: Db, o: Owner, id: string, key: string, body: AgentCall) {
  const row = await read(db, id, o);
  available(row, key);
  const { s, job, calls, spent } = row;
  const wallet = await readWallet(db, o.appId, o.userId);
  // Lượt có thể đã giữ hết phần cấp tay, nên kiểm tra nguồn lúc giữ thay vì số dư còn lại.
  const activePlan = wallet.access.plan === "pro" || (wallet.access.plan === "trial" && wallet.trialEnabled);
  if (!wallet.verified || (!s.manualOnly && !activePlan)) throw paused();
  const cfg = await config(env, db, o, s.agent.id).catch(() => {
    throw paused();
  });
  const target = cfg.active[0]!;
  if (!sameTarget(s.agent, target.m) || s.provider !== target.provider) throw paused();
  const { limit, ...estimate } = budget(s, job.heldCredits, spent, body, calls.at(-1));

  try {
    await db.batch([
      // Số lần gọi phải còn nguyên vì một lần gọi khác có thể đã chạy xong và tiêu thêm tiền từ lúc tính giới hạn.
      guard(
        db,
        sql`${cfg.valid} AND ${target.valid}
          AND EXISTS(SELECT 1 FROM agent_turns t JOIN ai_jobs j ON j.id=t.jobId
            WHERE t.jobId=${id} AND j.chargedCredits IS NULL AND t.closingAt IS NULL AND t.expiresAt>${dbTime})
          AND (SELECT count(*) FROM agent_calls WHERE jobId=${id})=${calls.length}
          AND ${withinDay(o.appId, estimate.reservedMicros, cfg.s.dailyMicros)}`,
      ),
      db.insert(agentCalls).values({ jobId: id, key, ordinal: calls.length, status: "running", ...estimate }),
      db.update(agentTurns).set({ expiresAt: expiry() }).where(eq(agentTurns.jobId, id)),
    ]);
  } catch (e) {
    if (!stale(e) && !isUniqueViolation(e)) throw e;
    const current = await read(db, id, o);
    available(current, key);
    if (current.calls.length !== calls.length) throw new AppError("conflict", "Vừa có lần gọi khác");
    throw paused();
  }
  return { s, limit, estimate, secret: target.secret, url: target.url, id, key };
}

// Cả hai bên đều kiểm tra sau khi ghi, nên bên đóng sau cùng luôn thấy đủ dữ liệu để quyết toán.
async function reconcile(db: Db, id: string) {
  const { job, turn, calls } = await read(db, id);
  if (turn.status !== "closing" || calls.some((c) => c.status === "running")) return turn;
  await settle(db, job, {
    from: ["running"],
    status: calls.some((c) => c.billed) ? "succeeded" : "failed",
    charged: turn.usedCredits,
  });
  return (await read(db, id)).turn;
}

/** Khóa lượt trước khi cộng tiền để không lọt thêm lần gọi giữa lúc đọc và quyết toán. */
export async function finishTurn(db: Db, o: Owner | undefined, id: string, { outcome }: FinishTurn, expired = false) {
  if (o) await read(db, id, o);
  await db
    .update(agentTurns)
    .set({ closingAt: new Date(), outcome })
    .where(and(eq(agentTurns.jobId, id), sql`closingAt IS NULL`, expired ? sql`expiresAt<=${dbTime}` : undefined));
  return reconcile(db, id);
}

/** Kiểm tra yêu cầu đóng từ thiết bị khác ngay cả khi kết nối hiện tại vẫn còn. */
export async function stopping(db: Db, id: string) {
  const t = await db.select().from(agentTurns).where(eq(agentTurns.jobId, id)).get();
  return !t || !!t.closingAt || t.expiresAt.getTime() <= Date.now();
}
async function recordCall(
  db: Db,
  id: string,
  key: string,
  s: Frozen,
  usage: AgentUsage,
  result: {
    billed: boolean;
    failure?: AgentFailure["code"];
    providerRequestId?: string;
    httpStatus?: number;
    free?: boolean;
    abandoned?: boolean;
  },
) {
  const { billed, failure, providerRequestId, free, abandoned } = result;
  // D1 có thể đã ghi thành công nhưng mất phản hồi. Điều kiện running giữ nguyên kết quả đầu tiên khi thử lại.
  const costMicros = free ? 0 : micros(units(s, usage));
  const write = () =>
    db.batch([
      db
        .update(agentCalls)
        .set({
          ...usage,
          billed,
          status: failure ? "failed" : "done",
          failure,
          providerRequestId,
          httpStatus: result.httpStatus,
          finishedAt: new Date(),
          costMicros,
        })
        .where(sql`jobId=${id} AND key=${key} AND status='running'`),
      db
        .update(agentTurns)
        .set({
          costMicros: sql`costMicros+${costMicros}`,
          expiresAt: sql`CASE WHEN closingAt IS NULL AND expiresAt>${dbTime} AND ${abandoned ? 1 : 0}=0 THEN ${expiry().getTime()} ELSE expiresAt END`,
        })
        .where(sql`jobId=${id} AND changes()=1`),
    ]);
  for (let attempt = 1; ; attempt++) {
    try {
      await write();
      return;
    } catch (error) {
      if (attempt >= WRITE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, WRITE_PAUSE_MS));
    }
  }
}

/** Phải ghi số token trước khi báo kết quả để ứng dụng không thấy chi phí tạm tính của lần gọi trước. */
export async function closeCall(
  db: Db,
  id: string,
  key: string,
  s: Frozen,
  usage: AgentUsage,
  billed: boolean,
  failure?: AgentFailure["code"],
  providerRequestId?: string,
  free = false,
  httpStatus?: number,
) {
  await recordCall(db, id, key, s, usage, { billed, failure, providerRequestId, free, httpStatus });
  const latest = await read(db, id);
  if (latest.turn.status === "closing") return reconcile(db, id);
  if (latest.t.expiresAt.getTime() <= Date.now()) return finishTurn(db, undefined, id, { outcome: "failed" }, true);
  return latest.turn;
}

/** Ưu tiên khoản giữ bị bỏ quên lâu nhất và dành thời gian cho các tác vụ định kỳ khác. */
export async function sweepAgent(db: Db) {
  const deadline = Date.now() + SWEEP_MS;
  const staleCalls = await db
    .select()
    .from(agentCalls)
    .where(sql`status='running' AND startedAt<${Date.now() - ABANDONED_CALL_MS}`)
    .orderBy(asc(agentCalls.startedAt))
    .limit(SWEEP_LIMIT);
  for (const c of staleCalls) {
    if (Date.now() >= deadline) return;
    try {
      const { s } = await read(db, c.jobId);
      if (Date.now() >= deadline) return;
      await recordCall(
        db,
        c.jobId,
        c.key,
        s,
        { inputTokens: c.inputTokens, cachedTokens: c.cachedTokens, outputTokens: 0, estimated: true },
        { billed: false, failure: "provider_timeout", abandoned: true },
      );
    } catch {
      console.error("Không thể đóng lần gọi Emotion");
    }
  }
  if (Date.now() >= deadline) return;
  const turns = await db
    .select({ id: agentTurns.jobId })
    .from(agentTurns)
    .innerJoin(aiJobs, eq(aiJobs.id, agentTurns.jobId))
    .where(
      sql`chargedCredits IS NULL AND (closingAt IS NOT NULL OR expiresAt<=${dbTime}) AND NOT EXISTS(SELECT 1 FROM agent_calls c WHERE c.jobId=${aiJobs.id} AND c.status='running')`,
    )
    .orderBy(sql`min(coalesce(closingAt,expiresAt),expiresAt)`)
    .limit(SWEEP_LIMIT);
  for (const t of turns) {
    if (Date.now() >= deadline) return;
    try {
      await finishTurn(db, undefined, t.id, { outcome: "failed" }, true);
    } catch {
      console.error("Không thể quyết toán Emotion");
    }
  }
}
