import { sql } from "drizzle-orm";
import { dbTime } from "../studio-access.ts";
const DAY_MS = 86_400_000;
export const TEST_MS = 240_000;

/** Gộp dự phòng chạy thử và lượt thật trong cùng giao dịch để hai bên không chi trùng ngân sách. */
export function withinDay(appId: string, amount: number, limit: number) {
  const day = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  return sql`${dbTime}<${day + DAY_MS} AND
 (SELECT coalesce(sum(CASE WHEN c.status='running' THEN c.reservedMicros ELSE c.costMicros END),0)
 FROM agent_calls c JOIN ai_jobs j ON j.id=c.jobId JOIN credit_accounts a ON a.id=j.accountId
 WHERE c.startedAt>=${day} AND a.appId=${appId})+
 (SELECT coalesce(sum(CASE WHEN finishedAt IS NULL AND createdAt>${dbTime}-${TEST_MS}
 THEN max(reservedMicros,costMicros) ELSE costMicros END),0) FROM agent_tests WHERE appId=${appId} AND createdAt>=${day})
 +${amount}<=${limit}`;
}
