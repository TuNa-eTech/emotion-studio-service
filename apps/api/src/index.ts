import { WorkerEntrypoint } from "cloudflare:workers";
import { authenticateWithAccess } from "./auth/access.ts";
import { createAdminApp } from "./routes/admin/index.ts";
import { createDb } from "./db/client.ts";
import { createPublicApp } from "./routes/public/index.ts";
import { type AiJobMessage, processJob, sweepJobs } from "./services/ai-jobs.ts";
import { sweepMediaFiles } from "./services/media-assets.ts";
import { processMediaJob, sweepMediaJobs } from "./services/media-worker.ts";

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
      const { jobId } = message.body;
      if (!(await processMediaJob(env, db, jobId))) await processJob(env, db, jobId);
      message.ack();
    }
  },
  async scheduled(_controller, env) {
    const db = createDb(env.DB);
    await Promise.all([sweepJobs(env, db), sweepMediaJobs(env, db), sweepMediaFiles(env, db)]);
  },
} satisfies ExportedHandler<Env, AiJobMessage>;
