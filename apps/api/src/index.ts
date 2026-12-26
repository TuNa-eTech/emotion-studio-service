import { WorkerEntrypoint } from "cloudflare:workers";
import { authenticateWithAccess } from "./auth/access.ts";
import { createAdminApp } from "./routes/admin/index.ts";
import { createDb } from "./db/client.ts";
import { createPublicApp } from "./routes/public/index.ts";
import { sweepWallets } from "./services/studio-access.ts";
import { type AiJobMessage, processJob, sweepJobs } from "./services/ai-jobs.ts";
import { sweepBilling } from "./services/billing/reconcile.ts";
import { bindLedger } from "./services/billing/ledger.ts";
import { billingLedger } from "./services/core-runtime.ts";

bindLedger(billingLedger);

const publicApp = createPublicApp();
const adminApp = createAdminApp(authenticateWithAccess);

/** Chỉ gọi được qua service binding từ Worker CMS, không có địa chỉ trên internet. */
export class Admin extends WorkerEntrypoint<Env> {
  override fetch(request: Request) {
    return adminApp.fetch(request, this.env, this.ctx);
  }
}

export default {
  fetch: (request, env, ctx) => publicApp.fetch(request, env, ctx),
  async queue(batch, env) {
    const db = createDb(env.DB);
    for (const message of batch.messages) {
      await processJob(env, db, message.body.jobId);
      message.ack();
    }
  },
  async scheduled(_controller, env, ctx) {
    const db = createDb(env.DB);
    // Mỗi lượt quét tự chạy tiếp dù một lượt khác bị lỗi.
    ctx.waitUntil(sweepBilling(env, db));
    ctx.waitUntil(sweepWallets(db));
    await sweepJobs(env, db);
  },
} satisfies ExportedHandler<Env, AiJobMessage>;
