import { and, asc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { InvalidMedia } from "../ai/media-metadata.ts";
import { parseMedia, supportsMedia } from "../ai/media-options.ts";
import {
  type Delivery,
  type MediaProvider,
  type Receipt,
  ProviderFault,
  validExternalId,
} from "../ai/media-provider.ts";
import { mediaProvider } from "../ai/media-registry.ts";
import type { Db } from "../db/client.ts";
import {
  aiJobs,
  studioAudit,
  creditAccounts,
  type MediaOutcome,
  type MediaPhase,
  mediaSteps,
  providerAccounts,
  providerCalls,
} from "../db/schema/index.ts";
import { AppError, notFound } from "../lib/errors.ts";
import { guard, stale } from "./ledger.ts";
import { dispatchGuard, maySubmit, type ProviderCall } from "./media-budget.ts";
import { storeDelivery } from "./media-delivery.ts";
import { readBoundAssets } from "./media-files.ts";
import { mediaRuntime, type MediaRuntime } from "./media-runtime.ts";

const LEASE_MS = 8 * 60_000;
const READ_LIMIT = 100;
const lostResponse = "Mất phản hồi khi gửi, cần đối soát";
type Step = typeof mediaSteps.$inferSelect;
type Job = typeof aiJobs.$inferSelect;
type Dependencies = { runtime: MediaRuntime; provider: typeof mediaProvider };
const defaults: Dependencies = { runtime: mediaRuntime, provider: mediaProvider };

async function enqueue(env: Env, jobId: string, delaySeconds: number) {
  try {
    await env.AI_JOBS.send({ jobId }, { delaySeconds });
  } catch {
    // nextAt đã ghi bền vững. Lịch quét tiếp tục phát nếu Queue tạm gián đoạn.
  }
}

const owns = (jobId: string, lease: string) => and(eq(mediaSteps.jobId, jobId), eq(mediaSteps.lease, lease));
const leased = (jobId: string, lease: string) =>
  sql`EXISTS (SELECT 1 FROM media_steps WHERE jobId = ${jobId} AND lease = ${lease})`;
const activeJob = (jobId: string) => and(eq(aiJobs.id, jobId), inArray(aiJobs.status, ["running", "queued"]));

/** Đồng bộ sau khi ví đã chốt, kể cả quyết định trực tiếp từ CMS. */
async function closeTerminal(db: Db, jobId: string) {
  const terminal = sql`EXISTS (SELECT 1 FROM ai_jobs WHERE id = ${jobId} AND status IN ('failed','succeeded'))`;
  await db.batch([
    db
      .update(providerCalls)
      .set({ closedAt: new Date() })
      .where(and(eq(providerCalls.jobId, jobId), isNull(providerCalls.closedAt), terminal)),
    db
      .update(mediaSteps)
      .set({ phase: "done", lease: null, nextAt: null })
      .where(and(eq(mediaSteps.jobId, jobId), terminal)),
  ]);
}

/** Mọi thao tác sau khi lấy quyền đều so lại lease. Chỉ queued có đường sang POST.
 * Khi hết lease ở submitting, không cách nào biết yêu cầu đã tới dịch vụ hay chưa. */
class MediaRun {
  constructor(
    private readonly env: Env,
    private readonly db: Db,
    private readonly deps: Dependencies,
    private readonly step: Step,
    private readonly call: ProviderCall,
    private readonly request: Job["request"],
    private readonly snapshot: Job["snapshot"],
    private readonly userId: string,
    private readonly lease: string,
  ) {}

  private async provider(): Promise<MediaProvider> {
    const { provider, providerAccountId, model, appId, credentialVersion } = this.call;
    const apiKey = await this.deps.runtime.loadCredential(this.env, this.db, {
      provider,
      appId,
      providerAccountId,
      credentialVersion: credentialVersion ?? undefined,
    });
    const account = await this.db
      .select({ baseUrl: providerAccounts.baseUrl })
      .from(providerAccounts)
      .where(eq(providerAccounts.id, providerAccountId))
      .get();
    return this.deps.provider(this.env, {
      provider,
      providerAccountId,
      model,
      apiKey,
      baseUrl: account?.baseUrl,
      mapping: this.snapshot?.mapping,
    });
  }

  private async review(reason: string, externalId?: string) {
    const { db, lease } = this;
    const { jobId } = this.call;
    const evidence = validExternalId(externalId) ? externalId : null;
    await db.batch([
      db
        .update(providerCalls)
        .set({ externalId: sql`COALESCE(externalId, ${evidence})` })
        .where(and(eq(providerCalls.id, this.call.id), leased(jobId, lease))),
      db
        .update(aiJobs)
        .set({ status: "needs_review", error: reason, ...(evidence && { providerRequestId: evidence }) })
        .where(and(activeJob(jobId), leased(jobId, lease))),
      db
        .update(mediaSteps)
        .set({
          phase: "review",
          reason: this.call.externalId && this.request.capability.startsWith("video.") ? pollable + reason : reason,
          lease: null,
          nextAt: null,
        })
        .where(owns(jobId, lease)),
    ]);
  }

  private async retry(phase: MediaPhase) {
    const { step, db, lease } = this;
    if (step.attempts >= READ_LIMIT || step.deadline.getTime() <= Date.now()) {
      await this.review("Chưa xác định được kết quả sau thời hạn tra cứu");
      return;
    }
    const delay = Math.min(300, 5 * 2 ** Math.min(step.attempts, 6));
    const changed = await db
      .update(mediaSteps)
      .set({
        phase,
        attempts: step.attempts + 1,
        lease: null,
        nextAt: new Date(Date.now() + delay * 1000),
      })
      .where(owns(step.jobId, lease))
      .returning({ id: mediaSteps.jobId })
      .get();
    if (changed) await enqueue(this.env, step.jobId, delay);
  }

  private async settle(outcome: MediaOutcome, resultKey?: string) {
    const { db, call, lease } = this;
    const { jobId } = call;
    const changed = await db
      .update(mediaSteps)
      .set({ phase: "settling", outcome })
      .where(owns(jobId, lease))
      .returning({ jobId: mediaSteps.jobId })
      .get();
    if (!changed) return;
    if (outcome === "unsubmitted" || outcome === "unbilled") {
      await db
        .update(providerCalls)
        .set({
          actualMicros: 0,
          verifiedAt: new Date(),
          source: outcome === "unsubmitted" ? "unsubmitted" : "provider",
          ...(outcome === "unsubmitted" && { submittedAt: null }),
        })
        .where(and(eq(providerCalls.id, call.id), leased(jobId, lease)));
    }
    try {
      const settled = await this.deps.runtime.settleManagedJob(db, {
        jobId,
        outcome,
        resultKey,
        units: call.units,
        providerRequestId: call.externalId ?? undefined,
      });
      if (!settled) await closeTerminal(db, jobId);
    } catch {
      await this.retry("settling");
    }
  }

  private async deliver(files?: Delivery[], adapter?: MediaProvider) {
    const { call, request, env, db, lease } = this;
    const { model, provider, jobId, externalId } = call;
    const video = parseMedia(request).kind === "video";
    const load = files
      ? async () => files
      : video && externalId
        ? async () => (adapter ?? (await this.provider())).fetch(externalId)
        : undefined;
    let key: string;
    try {
      key = await storeDelivery(env, db, { request, model, provider, mapping: this.snapshot?.mapping, jobId, lease }, load);
    } catch (error) {
      if (error instanceof InvalidMedia) return this.review("Chưa xác minh được đầy đủ tệp kết quả");
      return this.retry("fetching");
    }
    await this.settle("success", key);
  }

  private async received(receipt: Receipt, adapter: MediaProvider) {
    const { db, call, lease } = this;
    const { jobId } = call;
    const externalId = receipt.externalId ?? call.externalId;
    if (
      (externalId !== null && !validExternalId(externalId)) ||
      (call.externalId && externalId !== call.externalId) ||
      (receipt.status === "waiting" && !externalId)
    )
      return this.review("Không xác định được mã công việc");
    const fee = receipt.actualMicros;
    if (
      fee != null &&
      (!Number.isSafeInteger(fee) || fee < 0 || (call.actualMicros !== null && call.actualMicros !== fee))
    ) {
      return this.review("Số liệu chi phí không khớp");
    }
    // Lưu kết luận đã biết cùng chứng từ để khôi phục được cả lỗi trả đồng bộ,
    // dù khi đó dịch vụ không cấp mã cho phép tra lại.
    const cost = fee ?? call.actualMicros;
    const billed = cost === null ? receipt.billed : cost > 0;
    const failure = receipt.status === "failed" && billed != null ? (billed ? "billed_failure" : "unbilled") : null;
    const [, , rows] = await db.batch([
      db
        .update(providerCalls)
        .set({
          externalId,
          ...(fee != null && { actualMicros: fee, verifiedAt: new Date(), source: "provider" as const }),
        })
        .where(and(eq(providerCalls.id, call.id), leased(jobId, lease))),
      db
        .update(aiJobs)
        .set({ providerRequestId: externalId })
        .where(and(activeJob(jobId), leased(jobId, lease))),
      db
        .update(mediaSteps)
        .set({ phase: failure ? "settling" : receipt.status === "complete" ? "fetching" : "polling", outcome: failure })
        .where(owns(jobId, lease))
        .returning({ id: mediaSteps.jobId }),
    ]);
    if (!rows.length) return;
    call.externalId = externalId;
    if (fee != null) call.actualMicros = fee;
    if (receipt.status === "waiting") return this.retry("polling");
    if (failure) return this.settle(failure);
    if (receipt.status === "failed") return this.review("Nhà cung cấp báo lỗi, chưa xác minh được phí");
    if (receipt.files && receipt.files.length !== parseMedia(this.request).count) {
      return this.review("Thiếu tệp kết quả");
    }
    return this.deliver(receipt.files, adapter);
  }

  private async submit() {
    const { db, env, call, request, lease, userId } = this;
    const { appId, model, jobId, provider, providerAccountId } = call;
    let adapter: MediaProvider;
    let files;
    let configuration;
    try {
      const selection = { provider, model, request, mapping: this.snapshot?.mapping };
      if (this.step.deadline.getTime() <= Date.now() || !supportsMedia(selection)) {
        return this.settle("unsubmitted");
      }
      files = await readBoundAssets(env, db, { appId, userId, jobId, request, provider });
      configuration = await dispatchGuard(env, db, call, request, this.snapshot, userId);
      if (!configuration) return this.settle("unsubmitted");
      adapter = await this.provider();
      if (
        !(await this.deps.runtime.canSubmit(env, db, {
          appId,
          model,
          provider,
          providerAccountId,
          capability: request.capability,
        }))
      ) {
        return this.settle("unsubmitted");
      }
    } catch {
      return this.settle("unsubmitted");
    }
    const now = Date.now();
    const submitted = sql`EXISTS (SELECT 1 FROM provider_calls WHERE jobId = ${jobId} AND submittedAt = ${now})`;
    const [, , started] = await db.batch([
      db
        .update(providerCalls)
        .set({ submittedAt: new Date(now) })
        .where(
          and(
            eq(providerCalls.id, call.id),
            isNull(providerCalls.submittedAt),
            isNull(providerCalls.closedAt),
            leased(jobId, lease),
            maySubmit(call, now),
            configuration,
            sql`EXISTS (SELECT 1 FROM ai_jobs WHERE id = ${jobId} AND status = 'queued')`,
          ),
        ),
      db
        .update(aiJobs)
        .set({ status: "running", startedAt: new Date(now) })
        .where(and(eq(aiJobs.id, jobId), eq(aiJobs.status, "queued"), submitted, leased(jobId, lease))),
      db
        .update(mediaSteps)
        .set({ phase: "submitting", nextAt: new Date(now + LEASE_MS) })
        .where(and(owns(jobId, lease), eq(mediaSteps.phase, "queued"), submitted))
        .returning({ id: mediaSteps.jobId }),
    ]);
    if (!started.length) return this.settle("unsubmitted");
    let receipt: Receipt;
    try {
      receipt = await adapter.submit(request, files);
    } catch (e) {
      if (e instanceof ProviderFault && e.kind === "unsubmitted") return this.settle(e.kind);
      if (e instanceof ProviderFault && e.kind === "unbilled") {
        return this.received({ status: "failed", actualMicros: 0, externalId: e.externalId }, adapter);
      }
      const evidence = e instanceof ProviderFault ? e.externalId : undefined;
      // Speech trả tệp đồng bộ. Khi không có mã tra lại và chính sách hoàn
      // toàn bộ, phí người dùng luôn bằng 0 dù chưa biết giá vốn thực tế.
      if (this.request.capability === "speech.generate.v1" && this.snapshot?.refundPercent === 100 && !evidence) {
        return this.settle("undelivered");
      }
      return this.review(lostResponse, evidence);
    }
    await this.received(receipt, adapter);
  }

  async run() {
    const { phase, outcome, deadline } = this.step;
    if (phase === "queued" && !this.call.submittedAt) return this.submit();
    if (phase === "settling" && outcome && outcome !== "success") return this.settle(outcome);
    if (deadline.getTime() <= Date.now() && phase !== "settling") return this.review("Hết thời hạn tra cứu");
    if (phase === "fetching" || (phase === "settling" && outcome === "success")) return this.deliver();
    if (phase !== "polling" || !this.call.externalId) return this.review("Gián đoạn trong lúc gửi, cần đối soát");
    let adapter: MediaProvider;
    let receipt: Receipt;
    try {
      adapter = await this.provider();
      receipt = await adapter.poll(this.call.externalId);
    } catch {
      return this.retry("polling");
    }
    await this.received(receipt, adapter);
  }
}

/** Trả false duy nhất cho job cũ. Queue không cần biết nội dung, model hay tài khoản. */
export async function processMediaJob(
  env: Env,
  db: Db,
  jobId: string,
  deps: Dependencies = defaults,
): Promise<boolean> {
  const lease = crypto.randomUUID();
  const now = Date.now();
  const step = await db
    .update(mediaSteps)
    .set({ lease, nextAt: new Date(now + LEASE_MS) })
    .where(and(eq(mediaSteps.jobId, jobId), lte(mediaSteps.nextAt, new Date(now))))
    .returning()
    .get();
  if (!step) {
    return !!(await db.select({ id: mediaSteps.jobId }).from(mediaSteps).where(eq(mediaSteps.jobId, jobId)).get());
  }
  const row = await db
    .select({
      call: providerCalls,
      request: aiJobs.request,
      snapshot: aiJobs.snapshot,
      status: aiJobs.status,
      userId: creditAccounts.userId,
    })
    .from(providerCalls)
    .innerJoin(aiJobs, eq(aiJobs.id, providerCalls.jobId))
    .innerJoin(
      creditAccounts,
      and(eq(aiJobs.accountId, creditAccounts.id), eq(creditAccounts.appId, providerCalls.appId)),
    )
    .where(eq(providerCalls.jobId, jobId))
    .get();
  if (!row) throw new Error("Thiếu dữ liệu công việc");
  if (row.status === "failed" || row.status === "succeeded") await closeTerminal(db, jobId);
  else if (row.status === "needs_review") {
    await db.update(mediaSteps).set({ phase: "review", nextAt: null, lease: null }).where(owns(jobId, lease));
  } else {
    await new MediaRun(env, db, deps, step, row.call, row.request, row.snapshot, row.userId, lease).run();
  }
  return true;
}

export async function sweepMediaJobs(env: Env, db: Db, now = new Date()) {
  const terminal = await db
    .select({ jobId: mediaSteps.jobId })
    .from(mediaSteps)
    .innerJoin(aiJobs, eq(aiJobs.id, mediaSteps.jobId))
    .where(and(ne(mediaSteps.phase, "done"), inArray(aiJobs.status, ["failed", "succeeded"])))
    .limit(16);
  for (const { jobId } of terminal) await closeTerminal(db, jobId);
  const due = await db
    .select({ jobId: mediaSteps.jobId })
    .from(mediaSteps)
    .where(lte(mediaSteps.nextAt, now))
    .orderBy(asc(mediaSteps.nextAt))
    .limit(100);
  for (const { jobId } of due) await enqueue(env, jobId, 0);

  // Khôi phục các lần mất phản hồi từ phiên bản trước. Không chạm công
  // việc còn mã tra cứu, còn tệp hoặc cần biết chi phí mới chốt được ví.
  const lostSpeech = await db
    .select({ jobId: mediaSteps.jobId })
    .from(aiJobs)
    .innerJoin(mediaSteps, eq(mediaSteps.jobId, aiJobs.id))
    .innerJoin(providerCalls, eq(providerCalls.jobId, aiJobs.id))
    .where(and(
      eq(aiJobs.status, "needs_review"),
      eq(mediaSteps.phase, "review"),
      eq(mediaSteps.reason, lostResponse),
      isNull(aiJobs.chargedCredits),
      isNull(aiJobs.resultKey),
      isNull(aiJobs.providerRequestId),
      isNull(providerCalls.externalId),
      isNull(providerCalls.closedAt),
      sql`json_extract(${aiJobs.request}, '$.capability') = 'speech.generate.v1'
          AND json_extract(${aiJobs.snapshot}, '$.refundPercent') = 100`,
    ))
    .limit(8);
  for (const { jobId } of lostSpeech) {
    await mediaRuntime.settleManagedJob(db, { jobId, outcome: "undelivered" });
  }
}

// Chỉ tiếp tục tra cứu mã video đã nhận từ biên nhận. Mã HTTP khi mất phản hồi
// không chứng minh đó là mã tài nguyên của nhà cung cấp.
export const pollable = "pollable:";
export async function recheckMedia(env: Env, db: Db, appId: string, jobId: string, actor: string, reason: string) {
  const row = await db
    .select({
      externalId: providerCalls.externalId,
      request: aiJobs.request,
      snapshot: aiJobs.snapshot,
      call: providerCalls,
    })
    .from(providerCalls)
    .innerJoin(aiJobs, eq(aiJobs.id, providerCalls.jobId))
    .innerJoin(creditAccounts, eq(creditAccounts.id, aiJobs.accountId))
    .where(and(eq(providerCalls.jobId, jobId), eq(providerCalls.appId, appId), eq(creditAccounts.appId, appId)))
    .get();
  if (!row) throw notFound("tác vụ");
  const { externalId, snapshot, call } = row;
  if (
    !validExternalId(externalId) ||
    !row.request.capability.startsWith("video.") ||
    !snapshot ||
    snapshot.providerAccountId !== call.providerAccountId ||
    snapshot.model !== call.model ||
    snapshot.provider !== call.provider
  )
    throw new AppError("invalid_state", "Thiếu mã video đã xác minh");
  try {
    await db.batch([
      guard(
        db,
        sql`EXISTS (SELECT 1 FROM ai_jobs j JOIN media_steps s ON j.id=s.jobId JOIN provider_calls p ON p.jobId=j.id
 WHERE j.id=${jobId} AND j.status='needs_review' AND j.chargedCredits IS NULL AND j.providerRequestId=${externalId}
 AND p.appId=${appId} AND p.externalId=${externalId} AND p.submittedAt IS NOT NULL AND p.closedAt IS NULL
 AND s.phase='review' AND s.lease IS NULL AND substr(s.reason,1,${pollable.length})=${pollable})`,
      ),
      db.update(aiJobs).set({ status: "running", error: null }).where(eq(aiJobs.id, jobId)),
      db
        .update(mediaSteps)
        .set({
          phase: "polling",
          reason: null,
          outcome: null,
          attempts: READ_LIMIT,
          nextAt: new Date(),
          deadline: new Date(Date.now() + LEASE_MS),
        })
        .where(eq(mediaSteps.jobId, jobId)),
      db.insert(studioAudit).values({ actor, reason, appId, subject: jobId, action: "job.recheck" }),
    ]);
  } catch (error) {
    if (stale(error)) throw new AppError("conflict", "Tác vụ đã đổi hoặc chưa đủ bằng chứng tra cứu");
    throw error;
  }
  await enqueue(env, jobId, 0);
}
