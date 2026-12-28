import type { TurnFilter, TurnRow, AgentModelSettings, PriceFormula, AdjustAiJob } from "@app-hub/contracts";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { agentTurns, agentCalls, aiJobs, creditAccounts, user } from "../../db/schema/index.ts";
import { AppError, notFound } from "../../lib/errors.ts";
import { published, defaults } from "../studio-versions.ts";
import { adjustJob } from "../settlement.ts";
import { units, charge, micros, probeReserve } from "./price.ts";
const PAGE = 25;

/** Đọc giá đang công bố để bản nháp danh mục không làm sai phép tính thử. */
export async function estimateMessage(
  db: Db,
  appId: string,
  price: AgentModelSettings["price"],
  formula: PriceFormula | null,
) {
  const catalog = (await published(db, appId, "catalog"))?.settings ?? defaults("catalog");
  const trial = (await published(db, appId, "trial"))?.settings;
  if (catalog.scope !== "catalog") throw new AppError("invalid_state", "Kiểm tra danh mục");
  const n = units({ agent: { price } }, { inputTokens: 150000, cachedTokens: 105000, outputTokens: 6000 });
  const credits = charge({ formula: formula ?? catalog.value.formula, creditsPerUsd: catalog.value.creditsPerUsd }, n);
  const policy = trial?.scope === "trial" ? trial.value : null;
  return {
    credits,
    reservedMicros: probeReserve(price),
    costMicros: micros(n),
    trialMessages:
      policy?.enabled && credits ? Math.min(policy.limits.chat ?? 0, Math.floor(policy.credits / credits)) : 0,
  };
}

/** Lọc trước khi phân trang, chỉ lấy các lần gọi thuộc trang hiện tại. */
export async function listTurns(db: Db, appId: string, q: TurnFilter) {
  const state = sql<
    TurnRow["state"]
  >`CASE WHEN chargedCredits IS NOT NULL THEN 'settled' WHEN closingAt IS NOT NULL THEN 'closing' ELSE 'open' END`;
  const estimated = sql`exists(select 1 from agent_calls c where c.jobId=${aiJobs.id} and c.billed=1 and c.estimated=1)`;
  const rows = await db
    .select({ j: aiJobs, t: agentTurns, email: user.email, state, estimated })
    .from(agentTurns)
    .innerJoin(aiJobs, eq(aiJobs.id, agentTurns.jobId))
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .innerJoin(user, eq(user.id, creditAccounts.userId))
    .where(
      and(
        eq(creditAccounts.appId, appId),
        q.person ? sql`(instr(lower(${user.email}),lower(${q.person}))>0 OR ${user.id}=${q.person})` : undefined,
        q.model
          ? sql`(instr(lower(json_extract(snapshot,'$.agent.name')),lower(${q.model}))>0 OR json_extract(snapshot,'$.agent.id')=${q.model} OR json_extract(snapshot,'$.model')=${q.model})`
          : undefined,
        q.state ? sql`${state}=${q.state}` : undefined,
        q.feature ? eq(agentTurns.feature, q.feature) : undefined,
        q.estimated ? sql`${estimated}=${q.estimated === "yes" ? 1 : 0}` : undefined,
      ),
    )
    .orderBy(desc(aiJobs.createdAt), desc(aiJobs.id))
    .limit(PAGE + 1)
    .offset((q.page - 1) * PAGE);
  const page = rows.slice(0, PAGE);
  const calls = page.length
    ? await db
        .select()
        .from(agentCalls)
        .where(
          inArray(
            agentCalls.jobId,
            page.map((r) => r.j.id),
          ),
        )
        .orderBy(agentCalls.ordinal)
    : [];
  const items = page.map(({ j, t, email, state, estimated }): TurnRow => {
    const m = j.snapshot!.agent!;
    const parts = calls.filter((c) => c.jobId === j.id);
    const total = (k: "inputTokens" | "cachedTokens" | "outputTokens") => parts.reduce((n, c) => n + c[k], 0);
    return {
      id: j.id,
      email,
      state,
      model: m.id,
      name: m.name,
      feature: t.feature,
      createdAt: j.createdAt.toISOString(),
      outcome: t.outcome,
      costMicros: t.costMicros,
      heldCredits: j.chargedCredits === null ? j.heldCredits : 0,
      chargedCredits: j.chargedCredits,
      adjustedCredits: j.adjustedCredits,
      estimated: !!estimated,
      inputTokens: total("inputTokens"),
      cachedTokens: total("cachedTokens"),
      outputTokens: total("outputTokens"),
      calls: parts.map((c) => ({
        ...c,
        ordinal: c.ordinal + 1,
        durationMs: Math.max(0, (c.finishedAt?.getTime() ?? Date.now()) - c.startedAt.getTime()),
      })),
    };
  });
  return { items, more: rows.length > PAGE };
}

/** Chặn nhầm ứng dụng và tin chưa thu trước khi chuyển sang sổ hoàn dùng chung. */
export async function adjustTurn(db: Db, appId: string, id: string, actor: string, input: AdjustAiJob) {
  const get = () =>
    db
      .select({ charged: aiJobs.chargedCredits, adjustedCredits: aiJobs.adjustedCredits })
      .from(aiJobs)
      .innerJoin(agentTurns, eq(agentTurns.jobId, aiJobs.id))
      .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
      .where(and(eq(creditAccounts.appId, appId), eq(aiJobs.id, id)))
      .get();
  const row = await get();
  if (!row) throw notFound("tin nhắn");
  if (row.charged === null) throw new AppError("invalid_state", "Chờ quyết toán trước khi hoàn");
  await adjustJob(db, appId, id, actor, input);
  return { id, adjustedCredits: (await get())!.adjustedCredits };
}
