import { AgentCalling, callingKey, type ApproveModel, mappingKey, type ModelApproval, type StudioModel } from "@app-hub/contracts";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { modelApprovals, providerAccounts, studioAudit } from "../db/schema/index.ts";
import { AppError } from "../lib/errors.ts";
import { local, requireConnection } from "./connections.ts";

type Target = Pick<StudioModel, "providerAccountId" | "model" | "capability" | "mapping">;
const keyOf = (t: Pick<ModelApproval, "providerAccountId" | "model" | "capability" | "mapping">) =>
  JSON.stringify([t.providerAccountId, t.model, t.capability, t.mapping]);

export async function listApprovals(env: Env, db: Db, appId: string): Promise<ModelApproval[]> {
  const rows = await db
    .select({
      providerAccountId: modelApprovals.providerAccountId,
      model: modelApprovals.model,
      capability: modelApprovals.capability,
      mapping: modelApprovals.mapping,
      actor: modelApprovals.actor,
      createdAt: modelApprovals.createdAt,
    })
    .from(modelApprovals)
    .innerJoin(providerAccounts, eq(providerAccounts.id, modelApprovals.providerAccountId))
    .where(and(eq(providerAccounts.appId, appId), eq(providerAccounts.environment, env.ENVIRONMENT)))
    .orderBy(desc(modelApprovals.createdAt));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export type Approved = (target: Target, provider: string) => boolean;

/** Kết nối mô phỏng không tốn tiền nên không cần duyệt, nhưng chỉ chạy ở máy cục bộ. */
export async function approvals(env: Env, db: Db, appId: string): Promise<Approved> {
  const keys = new Set((await listApprovals(env, db, appId)).map(keyOf));
  return (target, provider) =>
    provider === "simulated" ? local(env) : !!env.AI_MASTER_KEY && keys.has(keyOf({ ...target, mapping: mappingKey(target.mapping) }));
}

export async function approveModel(env: Env, db: Db, appId: string, actor: string, input: ApproveModel) {
  const { providerAccountId, model, capability, approved, reason } = input;
  const account = await requireConnection(env, db, appId, providerAccountId);
  if (account.provider === "simulated" && !(local(env) && capability === "agent.chat.v1"))
    throw new AppError("invalid_state", "Kết nối mô phỏng không cần duyệt");
  const mapping =
    capability === "agent.chat.v1" ? callingKey(input.calling ?? AgentCalling.parse({})) : mappingKey(input.mapping);
  const target = and(
    eq(modelApprovals.providerAccountId, providerAccountId),
    eq(modelApprovals.model, model),
    eq(modelApprovals.capability, capability),
    eq(modelApprovals.mapping, mapping),
  );
  await db.batch([
    approved
      ? db.insert(modelApprovals).values({ providerAccountId, model, capability, mapping, actor }).onConflictDoNothing()
      : db.delete(modelApprovals).where(target),
    db.insert(studioAudit).values({
      appId,
      actor,
      reason,
      action: approved ? "model.approve" : "model.revoke",
      subject: [account.label, model, capability, ...(mapping ? [mapping] : [])].join(" / "),
    }),
  ]);
  return listApprovals(env, db, appId);
}
