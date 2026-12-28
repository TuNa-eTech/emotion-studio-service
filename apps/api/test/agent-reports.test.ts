import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { type FinancialReport } from "@app-hub/contracts";
import { admin } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";

it("giữ doanh thu lô Pro của tin nhắn tháng một, ghi vốn vào tháng gọi", async () => {
  const db = env.DB;
  const query = (month: string) =>
    admin<FinancialReport>("POST", "/apps/p8-report/reports/query", {
      from: "2026-" + month + "-01",
      to: "2026-" + month + "-28",
    });
  await db.batch(reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID).map((s) => db.prepare(s)));
  const jan = await query("01");
  const feb = await query("02");
  const at = Date.UTC(2026, 1, 1);
  await db.batch([
    db.prepare("delete from provider_calls where jobId='job-1'"),
    db.prepare(
      `update ai_jobs set request='{"capability":"agent.chat.v1"}',snapshot='{"agent":{"id":"one"},"model":"chat","providerAccountId":"acc"}' where id='job-1'`,
    ),
    db
      .prepare(
        "insert into agent_turns(jobId,feature,costMicros,ceilingCredits,expiresAt) values('job-1','chat',43000,200000,?)",
      )
      .bind(at),
    db
      .prepare(
        "insert into agent_calls(jobId,key,ordinal,status,billed,estimated,inputTokens,cachedTokens,outputTokens,costMicros,reservedMicros,startedAt) values('job-1','one',0,'done',1,0,10,0,20,43000,43000,?)",
      )
      .bind(at),
    db.prepare(
      "insert into credit_entries(id,accountId,key,kind,amount,jobId,createdAt) values('test','wallet8','hold:job-1','hold',-200000,'job-1',1)",
    ),
  ]);
  const first = await query("01");
  expect(first.agent).toMatchObject({ messages: 1, credits: 200000, costMicros: 0, issues: 0, medianCalls: 1 });
  expect(first.totals).toMatchObject({
    credits: jan.totals.credits,
    revenue: jan.totals.revenue,
    fee: jan.totals.fee,
    profit: jan.totals.profit! + 340000,
    count: jan.totals.count - 1,
  });
  const second = await query("02");
  expect(second.mediaTotals).toEqual(feb.mediaTotals);
  expect(second.agent).toMatchObject({ messages: 0, calls: 1, costMicros: 43000 });
  expect(second.totals.profit).toBe(feb.totals.profit! - 43000);
  await db.prepare("update credit_entries set amount=-1 where id='test'").run();
  expect((await query("01")).agent.issues).toBe(1);
});
