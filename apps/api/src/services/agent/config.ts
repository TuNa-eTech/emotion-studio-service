import { AgentModel, callingKey, providerInfo, type AgentSettings, type AgentModelSettings } from "@app-hub/contracts";
import { inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { user } from "../../db/schema/index.ts";
import { AppError } from "../../lib/errors.ts";
import { connections, loadCredential, local } from "../connections.ts";
import { listApprovals } from "../model-approvals.ts";
import { inAudience } from "../studio-audience.ts";
import { currentVersion, published } from "../studio-versions.ts";
import type { Wallet } from "../studio-access.ts";
import { funding } from "../wallet-funding.ts";

export type Owner = { appId: string; userId: string };
export const paused = () => new AppError("service_paused", "Emotion đang tạm dừng");
export const capability = "agent.chat.v1";
export const sameTarget = (a: AgentModelSettings, b: AgentModelSettings) =>
  a.providerAccountId === b.providerAccountId && a.model === b.model && callingKey(a.calling) === callingKey(b.calling);

async function targets(env: Env, db: Db, appId: string) {
  const accounts = await connections(env, db, appId);
  const approvals = await listApprovals(env, db, appId);
  return async (m: AgentModelSettings) => {
    const a = accounts.find((a) => a.id === m.providerAccountId && a.enabled);
    const invalid = (reason: string) => new AppError("invalid_state", m.name + " — " + reason);
    if (
      !a ||
      !["simulated", "vilao", "custom"].includes(a.provider) ||
      (a.provider === "custom" && !a.baseUrl) ||
      (a.provider === "simulated" && !local(env))
    )
      throw invalid("Kiểm tra kết nối trò chuyện");
    const mapping = callingKey(m.calling);
    if (
      a.provider !== "simulated" &&
      !approvals.some(
        (p) =>
          p.providerAccountId === a.id && p.model === m.model && p.capability === capability && p.mapping === mapping,
      )
    )
      throw invalid("Chưa duyệt cách gọi model");
    const secret = await loadCredential(env, db, { appId, providerAccountId: a.id, provider: a.provider }).catch(() => {
      throw invalid("Không đọc được khóa kết nối");
    });
    const valid = sql`EXISTS(SELECT 1 FROM provider_accounts WHERE id=${a.id} AND appId=${appId} AND revision=${a.revision} AND enabled=1 AND environment=${env.ENVIRONMENT})
 AND (${a.provider}='simulated' OR EXISTS(SELECT 1 FROM model_approvals WHERE providerAccountId=${a.id} AND model=${m.model} AND capability=${capability} AND mapping=${mapping}))`;
    return {
      m,
      secret,
      valid,
      provider: a.provider,
      url: a.provider === "custom" ? a.baseUrl : providerInfo[a.provider].baseUrl,
    };
  };
}

/** Kiểm tra cả quyền gọi và khả năng đọc khóa trước khi cho phép công bố. */
export async function validateAgent(env: Env, db: Db, appId: string, s: AgentSettings) {
  const fail = (reason: string) => new AppError("invalid_state", reason);
  if (s.audience.mode === "selected" && s.audience.userIds.length) {
    const ids = s.audience.userIds;
    if ((await db.select({ id: user.id }).from(user).where(inArray(user.id, ids))).length !== ids.length)
      throw fail("Kiểm tra mã người dùng trong nhóm thử");
  }
  const enabled = s.models.filter((m) => m.enabled);
  for (const m of s.models)
    if (s.models.filter((n) => m.id === n.id).length > 1) throw fail(m.name + " — Mã model bị trùng");
  if (!s.enabled) return;
  if (enabled.filter((m) => m.isDefault).length !== 1)
    throw fail("Bật ít nhất một model và chọn đúng một model mặc định");
  const check = await targets(env, db, appId);
  for (const m of enabled) {
    if (m.maxOutputTokens >= m.contextTokens) throw fail(m.name + " — Giới hạn đầu ra phải nhỏ hơn cửa sổ ngữ cảnh");
    if (!m.price.inputMicros || !m.price.outputMicros) throw fail(m.name + " — Giá đầu vào và đầu ra phải lớn hơn 0");
    if (m.efforts.length ? !m.defaultEffort || !m.efforts.includes(m.defaultEffort) : m.defaultEffort !== null)
      throw fail(m.name + " — Kiểm tra mức suy nghĩ mặc định");
    await check(m);
  }
}
/** Đối chiếu lại kết nối đang hoạt động vì quản trị viên có thể thu hồi duyệt giữa lượt. */
export async function config(env: Env, db: Db, { appId, userId }: Owner, id?: string) {
  const version = await published(db, appId, "agent");
  if (version?.settings.scope !== "agent") throw paused();
  const s = version.settings.value;
  if (!s.enabled || !inAudience(s, userId)) throw paused();
  const check = await targets(env, db, appId);
  const models = s.models.filter((m) => m.enabled && (!id || m.id === id));
  if (id && !models.length) throw new AppError("unsupported_options", "Model không khả dụng");
  const active = [];
  for (const m of models) {
    try {
      active.push(await check(m));
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
  }
  if (!active.length) throw paused();
  return { s, active, id: version.id, valid: currentVersion(appId, "agent", version.id) };
}
/** Emotion có thể hoạt động ngay cả khi danh mục media đang tắt. */
export function plan(w: Wallet) {
  if (!w.access.manualCredits && w.access.plan === "free") throw new AppError("plan_required", "Cần credit cấp tay hoặc gói Pro, Trial");
  if (!w.access.manualCredits && w.access.plan === "trial" && (!w.trialEnabled || !quota(w)?.limit))
    throw new AppError("trial_disabled", "Dùng thử đang tắt");
  if (!w.verified) throw paused();
  return w.access.plan;
}
function quota(w: Wallet) {
  if (w.access.manualCredits && funding(w, "chat").manualOnly) return null;
  return w.access.plan === "trial"
    ? {
        limit: 0,
        held: 0,
        used: 0,
        resetsAt: w.access.periodEnd,
        ...w.access.quotas.find((q) => q.kind === "chat"),
        kind: "chat" as const,
      }
    : null;
}
/** Chỉ trả thông tin công khai để ứng dụng phân biệt nâng gói, hết quyền và tạm dừng. */
export async function models(env: Env, db: Db, w: Wallet) {
  try {
    plan(w);
    const { active } = await config(env, db, w);
    return { status: "ready", models: active.map(({ m }) => AgentModel.parse(m)), quota: quota(w) };
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    return {
      status: e.code === "plan_required" || e.code === "trial_disabled" ? e.code : "paused",
      models: [],
      quota: quota(w),
    };
  }
}
