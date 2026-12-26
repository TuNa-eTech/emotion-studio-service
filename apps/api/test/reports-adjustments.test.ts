import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { FinancialReport, type ReportFilter } from "@app-hub/contracts";
import { admin } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";
import { refreshAlerts } from "../src/services/reports/reconcile.ts";

const path = "/apps/p8-report/reports/";
const period = { from: "2026-01-01", to: "2026-02-28" };

async function report(filter: Partial<ReportFilter> = {}) {
  return FinancialReport.parse(await admin("POST", path + "query", { ...period, ...filter }));
}
it("trả credit sau thu, hết hạn, tranh chấp liên kết hoàn và dự toán không cộng hai lần", async () => {
  const db = env.DB;
  await db.batch(reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID).map((q) => db.prepare(q)));
  await db.batch(
    [
      "update job_allocations set adjusted=charged where jobId='job-16'",
      "update ai_jobs set status='failed',adjustedCredits=chargedCredits where id='job-16'",
      "update credit_lots set spent=spent-200000,expired=200000,expiresAt=startsAt+500 where id='feb'",
      "update provider_calls set actualMicros=370000 where jobId='job-16'",
      "update provider_calls set closedAt=null where jobId='job-2'",
      "update ai_jobs set status='running' where id='job-2'",
      "insert into billing_fee_revisions(orderId,polarModifiedAt,feeCents,observedAt) values('extra','v1',80,1),('extra','v2',83,2)",
      "insert into billing_adjustments(id,environment,kind,polarId,polarModifiedAt,orderId,polarDisputeId,status,amountCents,taxCents,feeCents,createdAt,updatedAt) values('d','sandbox','dispute','dispute','v1','extra',null,'lost',100,0,10,1,1),('r','sandbox','refund','refund','v1','extra','dispute','succeeded',100,0,null,1,1)",
    ].map((q) => db.prepare(q)),
  );
  expect((await report({ jobId: "job-16" })).totals).toMatchObject({ profit: -370000, credits: 0, revenue: 0, fee: 0 });
  const data = await report();
  expect(data.orders.find((o) => o.orderId === "extra")).toMatchObject({
    refund: 1000000,
    fee: 930000,
    feeChanges: [{ fee: 800000 }, { fee: 830000 }],
  });
  expect(data.cash.expired).toBe(713572);
  expect(data.totals).toMatchObject({ profit: null, pending: 400000, running: 1, estimated: 31 * 340000 });
  for (const [scope, target] of [
    ["model", "clip"],
    ["provider", "mock"],
    ["userId", "u8"],
    ["app", ""],
  ]) {
    await admin("POST", path + "rules", { cycle: "day", scope, target, limitMicros: 5150000, enabled: true });
  }
  const day = async () => (await report()).alerts.filter((a) => a.period === "2026-01-05" && a.active);
  expect(await day()).toHaveLength(4);
  await db.prepare("update provider_calls set closedAt=1,actualMicros=0 where jobId='job-2'").run();
  await refreshAlerts(db);
  expect(await day()).toHaveLength(0);
  expect((await report()).totals.pending).toBe(0);
  await db.prepare("update billing_orders set feeCents=null where id='jan'").run();
  expect((await report({ to: "2026-01-31" })).cash).toMatchObject({ estimatedFees: 1, fee: 2080000 });
  await db.prepare("update provider_calls set providerAccountId='other',externalId='ext-1' where jobId='job-2'").run();
  const lines = [
    {
      provider: "mock",
      providerAccountId: "other",
      externalId: "ext-1",
      jobId: "job-1",
      actualMicros: 10000,
      reference: "ref",
    },
  ];
  expect(await admin("POST", path + "preview", { lines, reason: "Đối chiếu tài khoản" })).toMatchObject({
    rows: [{ state: "unmatched" }],
  });
  await db.prepare("update ai_jobs set snapshot=null where id='job-3'").run();
  expect((await report({ jobId: "job-3" })).totals.count).toBe(0);
});
