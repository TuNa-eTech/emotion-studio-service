import { WorkerEntrypoint } from "cloudflare:workers";
import { authenticateWithAccess } from "./auth/access.ts";
import { createAdminApp } from "./routes/admin/index.ts";
import { createDb } from "./db/client.ts";
import { createPublicApp } from "./routes/public/index.ts";
import { type AiJobMessage, processJob, sweepJobs } from "./services/ai-jobs.ts";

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
  scheduled: (_controller, env) => sweepJobs(env, createDb(env.DB)),
} satisfies ExportedHandler<Env, AiJobMessage>;
