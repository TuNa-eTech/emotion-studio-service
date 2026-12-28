import { AiJobOutput, isVisual } from "@app-hub/contracts";
import type { AdminAiJob, AiJob, AiJobStatus, CreateAiJob, ResolveAiJob } from "@app-hub/contracts";
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { creditsFor } from "../ai/pricing.ts";
import { type AiOutput, ProviderRejected } from "../ai/provider.ts";
import { type Providers, providersFor } from "../ai/registry.ts";
import type { Db } from "../db/client.ts";
import { pollable } from "./media-worker.ts";
import { aiJobs, creditAccounts, user, mediaSteps } from "../db/schema/index.ts";
import { AppError, notFound } from "../lib/errors.ts";
import { admit, lookupJob } from "./admission.ts";
import { media } from "./media-port.ts";
import { settle, settleManagedJob } from "./settlement.ts";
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
  chargedCredits: row.chargedCredits === null ? null : row.chargedCredits - row.adjustedCredits,
  ...(row.snapshot && {
    quality: row.snapshot.quality,
    refundPercent: row.snapshot.refundPercent,
    ...(row.chargedCredits !== null && { refundedCredits: row.heldCredits - row.chargedCredits + row.adjustedCredits }),
  }),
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
  const { app, userId } = input;
  const { job, fresh } = await admit(env, db, { appId: app.id, userId }, input, providers);
  if (fresh) await enqueue(env, job.id);
  return present(env, db, app, userId, job);
}

/** Mọi liên kết tải được dựng lại từ API, kể cả khi adapter có thông tin URL ngoài. */
async function present(env: Env, db: Db, app: AppRef, userId: string, row: JobRow): Promise<AiJob> {
  const job = toAiJob(row, app.slug, env.API_ORIGIN);
  if (!row.snapshot || !job.resultUrl) return job;
  const resultUrl = job.resultUrl;
  const outputs = await media.listMediaOutputs(db, { appId: app.id, userId, jobId: job.id, resultUrl });
  return {
    ...job,
    resultUrl: outputs.length ? resultUrl : null,
    outputs: outputs.map((o) => AiJobOutput.parse({ ...o, resultUrl: resultUrl + "?index=" + o.index })),
  };
}

export async function jobByKey(env: Env, db: Db, app: AppRef, userId: string, requestKey: string) {
  const row = await lookupJob(db, { appId: app.id, userId }, requestKey);
  if (!row || row.job.snapshot?.agent) throw notFound("job");
  return present(env, db, app, userId, row.job);
}

/** Credit đã giữ xong, nên lỗi Queue không được làm hỏng yêu cầu: `sweepJobs` sẽ gửi lại sau. */
async function enqueue(env: Env, jobId: string): Promise<void> {
  try {
    await env.AI_JOBS.send({ jobId });
  } catch {
    console.error({ message: "ai job enqueue failed", jobId });
  }
}

/** Xử lý một tin nhắn từ Queue. Gọi lại với cùng job thì không làm gì. */
export async function processJob(
  env: Env,
  db: Db,
  jobId: string,
  providers: Providers = providersFor(env),
): Promise<void> {
  const job = await db
    .update(aiJobs)
    .set({ status: "running", startedAt: new Date() })
    .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "queued"), isNull(aiJobs.snapshot)))
    .returning()
    .get();
  if (!job) return;

  let output: AiOutput;
  try {
    const provider = providers[job.provider as keyof Providers];
    if (!provider || isVisual(job.request)) throw new ProviderRejected(`Không có nhà cung cấp "${job.provider}"`);
    output = await provider.generate(job.request, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
  } catch (error) {
    const message =
      error instanceof DOMException && error.name === "TimeoutError" ? error.message : "Nhà cung cấp không trả kết quả";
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
  } catch {
    await holdForReview(db, job.id, { ...usage, error: "Không lưu được kết quả" });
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
  console.error({ message: "ai job needs review", jobId });
  await db
    .update(aiJobs)
    .set({ ...usage, status: "needs_review" })
    .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "running")));
}

/** Chạy định kỳ để không job nào bị bỏ quên cùng số credit đang giữ. */
export async function sweepJobs(env: Env, db: Db, now = new Date()): Promise<void> {
  const before = (ms: number) => new Date(now.getTime() - ms);
  const lost = await db
    .select({ id: aiJobs.id })
    .from(aiJobs)
    .where(and(isNull(aiJobs.snapshot), eq(aiJobs.status, "queued"), lt(aiJobs.createdAt, before(REQUEUE_AFTER_MS))))
    .limit(100);
  for (const { id } of lost) await enqueue(env, id);

  await db
    .update(aiJobs)
    .set({ status: "needs_review", error: "Tiến trình xử lý dừng giữa chừng" })
    .where(
      and(isNull(aiJobs.snapshot), eq(aiJobs.status, "running"), lt(aiJobs.startedAt, before(ABANDONED_AFTER_MS))),
    );
}

const joined = (db: Db) =>
  db
    .select({ job: aiJobs, user, stepReason: mediaSteps.reason })
    .from(aiJobs)
    .innerJoin(
      creditAccounts,
      and(eq(creditAccounts.id, aiJobs.accountId), sql`json_extract(${aiJobs.snapshot},'$.agent') IS NULL`),
    )
    .leftJoin(mediaSteps, eq(mediaSteps.jobId, aiJobs.id))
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
  return present(env, db, app, userId, await requireOwnJob(db, app.id, userId, jobId));
}

export async function serveResult(
  env: Env,
  db: Db,
  app: AppRef,
  userId: string,
  jobId: string,
  index = 0,
): Promise<Response> {
  const job = await requireOwnJob(db, app.id, userId, jobId);
  if (job.status !== "succeeded") throw notFound("kết quả");
  if (job.snapshot) return media.serveMediaResult(env, db, { appId: app.id, userId, jobId, index });
  if (index !== 0) throw notFound("kết quả");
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

type Joined = { stepReason: string | null; job: JobRow; user: typeof user.$inferSelect };

const toAdminJob = (row: Joined, app: AppRef, env: Env): AdminAiJob => ({
  ...toAiJob(row.job, app.slug, env.API_ORIGIN),
  resultUrl: null,
  canRecheck:
    row.job.status === "needs_review" && !!row.job.providerRequestId && !!row.stepReason?.startsWith(pollable),
  user: toUser(row.user),
  provider: row.job.provider,
  ...(row.job.snapshot && {
    providerAccountId: row.job.snapshot.providerAccountId,
    model: row.job.snapshot.model,
    version: row.job.snapshot.version,
  }),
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
      .where(and(eq(aiJobs.id, input.jobId), eq(creditAccounts.appId, input.app.id)))
      .get();
  const row = await find();
  if (!row) throw notFound("job");
  if (Boolean(row.job.snapshot) !== ("reason" in input)) {
    throw new AppError("invalid_state", "Cần xác nhận tình trạng tính phí và lý do đối soát");
  }
  const charge = input.outcome === "charge";
  const settled =
    "reason" in input
      ? await settleManagedJob(
          db,
          { jobId: row.job.id, outcome: input.outcome },
          { actor: input.resolvedBy, reason: input.reason },
        )
      : await settle(db, row.job, {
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

export async function adminJob(env: Env, db: Db, app: AppRef, id: string) {
  const row = await joined(db)
    .where(and(eq(aiJobs.id, id), eq(creditAccounts.appId, app.id)))
    .get();
  if (!row) throw notFound("job");
  return toAdminJob(row, app, env);
}
