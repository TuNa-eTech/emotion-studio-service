import type { AdminAiJob, AiJob, AiJobStatus, CreateAiJob, ResolveAiJob } from "@app-hub/contracts";
import { and, desc, eq, exists, inArray, lt, not } from "drizzle-orm";
import { isMediaJob } from "./media-budget.ts";
import { serveMediaResult } from "./media-files.ts";
import { creditsFor, countUnits, priceOf } from "../ai/pricing.ts";
import { type AiOutput, ProviderRejected } from "../ai/provider.ts";
import { type Providers, providersFor } from "../ai/registry.ts";
import type { Db } from "../db/client.ts";
import { aiJobs, creditAccounts, user } from "../db/schema/index.ts";
import { AppError, isCheckViolation, isUniqueViolation, notFound } from "../lib/errors.ts";
import { ensureAccount, holdStatements, settleStatements } from "./credits.ts";
import { toUser } from "./licenses.ts";

/*
 * Vòng đời: queued → running → succeeded | failed | needs_review.
 *
 * Bước queued → running chỉ thành công một lần, và luôn xảy ra trước khi gọi nhà cung cấp.
 * Nhờ vậy Queue giao một job nhiều lần cũng chỉ có một lần gọi bị tính tiền. Từ lúc đó không có
 * chỗ nào gọi lại: nếu không rõ kết quả thì job vào needs_review và credit vẫn được giữ.
 */

export interface AiJobMessage {
  jobId: string;
}

type JobRow = typeof aiJobs.$inferSelect;

const PROVIDER_TIMEOUT_MS = 5 * 60_000;
/** Lâu hơn mức này mà vẫn "queued" thì coi như tin nhắn đã thất lạc và gửi lại. */
const REQUEUE_AFTER_MS = 5 * 60_000;
/** Queue cho mỗi lần chạy tối đa 15 phút, nên quá mức này chắc chắn không còn ai xử lý. */
const ABANDONED_AFTER_MS = 20 * 60_000;

const toAiJob = (row: JobRow, app: string, apiOrigin: string): AiJob => ({
  id: row.id,
  status: row.status,
  capability: row.request.capability,
  heldCredits: row.heldCredits,
  chargedCredits: row.chargedCredits,
  resultUrl: row.status === "succeeded" ? `${apiOrigin}/v1/me/apps/${app}/ai/jobs/${row.id}/result` : null,
  createdAt: row.createdAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
});

type AppRef = { id: string; slug: string };

export async function createJob(
  env: Env,
  db: Db,
  input: CreateAiJob & { app: AppRef; userId: string },
  providers: Providers = providersFor(env),
): Promise<AiJob> {
  const { app, request, requestKey } = input;
  const { provider, creditsPer1000 } = priceOf(request);
  if (!providers[provider]) throw new AppError("invalid_state", "Tính năng AI này chưa được bật");

  const account = await ensureAccount(db, app.id, input.userId);
  const id = crypto.randomUUID();
  const heldCredits = creditsFor(countUnits(request), creditsPer1000);
  try {
    const [rows] = await db.batch([
      db
        .insert(aiJobs)
        .values({ id, accountId: account.id, requestKey, request, provider, creditsPer1000, heldCredits })
        .returning(),
      ...holdStatements(db, { accountId: account.id, jobId: id, amount: heldCredits }),
    ]);
    const row = rows[0];
    if (!row) throw new Error("ai job missing after insert");
    await enqueue(env, row.id);
    return toAiJob(row, app.slug, env.API_ORIGIN);
  } catch (error) {
    if (isCheckViolation(error)) {
      throw new AppError("insufficient_credit", `Cần ${heldCredits} credit nhưng số dư không đủ`);
    }
    if (!isUniqueViolation(error)) throw error;
  }

  // App gửi lại yêu cầu cũ: trả về job đã có, không giữ thêm credit.
  const existing = await db
    .select()
    .from(aiJobs)
    .where(and(eq(aiJobs.accountId, account.id), eq(aiJobs.requestKey, requestKey)))
    .get();
  if (!existing || JSON.stringify(existing.request) !== JSON.stringify(request)) {
    throw new AppError("conflict", "Mã yêu cầu này đã dùng cho một nội dung khác");
  }
  return toAiJob(existing, app.slug, env.API_ORIGIN);
}

/** Credit đã giữ xong, nên lỗi Queue không được làm hỏng yêu cầu: `sweepJobs` sẽ gửi lại sau. */
async function enqueue(env: Env, jobId: string): Promise<void> {
  try {
    await env.AI_JOBS.send({ jobId });
  } catch (error) {
    console.error({ message: "ai job enqueue failed", jobId, error: String(error) });
  }
}

/** Xử lý một tin nhắn từ Queue. Gọi lại với cùng job thì không làm gì. */
export async function processJob(env: Env, db: Db, jobId: string, providers: Providers = providersFor(env)): Promise<void> {
  const job = await db
    .update(aiJobs)
    .set({ status: "running", startedAt: new Date() })
    .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "queued"), not(isMediaJob)))
    .returning()
    .get();
  if (!job) return;

  let output: AiOutput;
  try {
    const provider = providers[job.provider as keyof Providers];
    if (!provider) throw new ProviderRejected(`Không có nhà cung cấp "${job.provider}"`);
    output = await provider.generate(job.request, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof ProviderRejected) {
      await settle(db, job, { from: ["running", "needs_review"], status: "failed", charged: 0, error: message });
    } else {
      await holdForReview(db, job.id, { error: message });
    }
    return;
  }

  const usage = { units: output.units, providerRequestId: output.requestId };
  const resultKey = `ai-results/${job.id}`;
  try {
    await env.FILES.put(resultKey, output.body, { httpMetadata: { contentType: output.contentType } });
  } catch (error) {
    await holdForReview(db, job.id, { ...usage, error: `Không lưu được kết quả: ${String(error)}` });
    return;
  }

  const actual = creditsFor(output.units, job.creditsPer1000);
  if (actual > job.heldCredits) {
    console.warn({ message: "ai job cost more than held", jobId, held: job.heldCredits, actual });
  }
  const settled = await settle(db, job, {
    ...usage,
    from: ["running", "needs_review"],
    status: "succeeded",
    // Không bao giờ thu quá số đã báo và đã giữ.
    charged: Math.min(actual, job.heldCredits),
    resultKey,
  });
  // Nhân sự đã kết luận job trong lúc chờ, nên kết quả này không còn ai nhận.
  if (!settled) await env.FILES.delete(resultKey);
}

type JobUsage = Partial<Pick<JobRow, "units" | "providerRequestId" | "resultKey" | "error">>;

async function holdForReview(db: Db, jobId: string, usage: JobUsage): Promise<void> {
  console.error({ message: "ai job needs review", jobId, error: usage.error });
  await db
    .update(aiJobs)
    .set({ ...usage, status: "needs_review" })
    .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "running")));
}

/** Chốt job và credit trong một transaction. Trả về false nếu job không còn ở trạng thái `from`. */
async function settle(
  db: Db,
  job: JobRow,
  input: JobUsage & { from: AiJobStatus[]; status: "succeeded" | "failed"; charged: number; settledBy?: string },
): Promise<boolean> {
  const { from, status, charged, settledBy = null, ...usage } = input;
  const isOpen = and(eq(aiJobs.id, job.id), inArray(aiJobs.status, from));
  const [, , rows] = await db.batch([
    ...settleStatements(db, {
      accountId: job.accountId,
      jobId: job.id,
      refund: job.heldCredits - charged,
      settledBy,
      when: exists(db.select({ id: aiJobs.id }).from(aiJobs).where(isOpen)),
    }),
    // Đổi trạng thái sau cùng, vì hai câu lệnh trên còn dựa vào trạng thái cũ.
    db
      .update(aiJobs)
      .set({ ...usage, status, chargedCredits: charged, finishedAt: new Date() })
      .where(isOpen)
      .returning({ id: aiJobs.id }),
  ]);
  return rows.length > 0;
}

/** Chạy định kỳ để không job nào bị bỏ quên cùng số credit đang giữ. */
export async function sweepJobs(env: Env, db: Db, now = new Date()): Promise<void> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const lost = await db
    .select({ id: aiJobs.id })
    .from(aiJobs)
    .where(and(eq(aiJobs.status, "queued"), lt(aiJobs.createdAt, before(REQUEUE_AFTER_MS)), not(isMediaJob)))
    .limit(100);
  for (const { id } of lost) await enqueue(env, id);

  await db
    .update(aiJobs)
    .set({ status: "needs_review", error: "Tiến trình xử lý dừng giữa chừng" })
    .where(and(eq(aiJobs.status, "running"), lt(aiJobs.startedAt, before(ABANDONED_AFTER_MS)), not(isMediaJob)));
}

const joined = (db: Db) =>
  db
    .select({ job: aiJobs, user })
    .from(aiJobs)
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .innerJoin(user, eq(user.id, creditAccounts.userId))
    .$dynamic();

async function requireOwnJob(db: Db, appId: string, userId: string, jobId: string): Promise<JobRow> {
  const row = await joined(db)
    .where(and(eq(aiJobs.id, jobId), eq(creditAccounts.appId, appId), eq(creditAccounts.userId, userId)))
    .get();
  if (!row) throw notFound("job");
  return row.job;
}

export async function getJob(env: Env, db: Db, app: AppRef, userId: string, jobId: string): Promise<AiJob> {
  return toAiJob(await requireOwnJob(db, app.id, userId, jobId), app.slug, env.API_ORIGIN);
}

export async function serveResult(env: Env, db: Db, app: AppRef, userId: string, jobId: string): Promise<Response> {
  const job = await requireOwnJob(db, app.id, userId, jobId);
  if (job.resultKey?.startsWith("ai-private/")) {
    return serveMediaResult(env, db, { appId: app.id, userId, jobId, index: 0 });
  }
  const object = job.status === "succeeded" && job.resultKey ? await env.FILES.get(job.resultKey) : null;
  if (!object) throw notFound("kết quả");
  return new Response(object.body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Length": String(object.size),
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

type Joined = { job: JobRow; user: typeof user.$inferSelect };

const toAdminJob = (row: Joined, app: AppRef, env: Env): AdminAiJob => ({
  ...toAiJob(row.job, app.slug, env.API_ORIGIN),
  user: toUser(row.user),
  provider: row.job.provider,
  providerRequestId: row.job.providerRequestId,
  error: row.job.error,
});

export async function listJobs(env: Env, db: Db, app: AppRef, status?: AiJobStatus): Promise<AdminAiJob[]> {
  const rows = await joined(db)
    .where(and(eq(creditAccounts.appId, app.id), status && eq(aiJobs.status, status)))
    .orderBy(desc(aiJobs.createdAt))
    .limit(200);
  return rows.map((row) => toAdminJob(row, app, env));
}

/** Nhân sự kết luận job sau khi đối chiếu với nhà cung cấp. */
export async function resolveJob(
  env: Env,
  db: Db,
  input: ResolveAiJob & { app: AppRef; jobId: string; resolvedBy: string },
): Promise<AdminAiJob> {
  const find = () =>
    joined(db)
      .where(and(eq(aiJobs.id, input.jobId), eq(creditAccounts.appId, input.app.id), not(isMediaJob)))
      .get();
  const row = await find();
  if (!row) throw notFound("job");
  const charge = input.outcome === "charge";
  const settled = await settle(db, row.job, {
    from: ["needs_review"],
    // Thu tiền mà không có file thì vẫn là "failed": người dùng không nhận được gì.
    status: charge && row.job.resultKey ? "succeeded" : "failed",
    charged: charge ? row.job.heldCredits : 0,
    settledBy: input.resolvedBy,
  });
  if (!settled) throw new AppError("invalid_state", "Job này không chờ kiểm tra");
  const after = await find();
  if (!after) throw notFound("job");
  return toAdminJob(after, input.app, env);
}
