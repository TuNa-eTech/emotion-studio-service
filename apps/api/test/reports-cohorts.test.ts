import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { FinancialReport, type ReportFilter } from "@app-hub/contracts";
import { admin } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";
const path = "/apps/p8-report/reports/";
const period = { from: "2026-01-01", to: "2026-02-28" };
async function report(q: Partial<ReportFilter> = {}) {
  return FinancialReport.parse(await admin("POST", path + "query", { ...period, ...q }));
}

it("so sánh cả kỳ, không tăng độ phủ nếu chưa gửi và không nhân đôi tác vụ nhiều lô", async () => {
  const db = env.DB;
  const queries = [
    ...reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID),
    "insert into user(id,name,email,createdAt,updatedAt) values('u9','Thử','p9@localhost.test',1,1)",
    "insert into credit_accounts(id,appId,userId,createdAt,updatedAt) select 'wallet9',appId,'u9',1,1 from credit_accounts where id='wallet8'",
    "update ai_jobs set accountId='wallet9',status='failed' where id in ('job-238','job-237','job-236')",
    "update provider_calls set provider='second',model='+SUM(1)',providerAccountId='acc2' where jobId in ('job-238','job-237','job-236')",
    "update provider_calls set submittedAt=null,source='unsubmitted' where jobId='job-238'",
    "update provider_calls set actualMicros=null,estimatedMicros=null where jobId='job-237'",
    "update ai_jobs set status='needs_review',chargedCredits=null where id='job-235'",
    "update provider_calls set actualMicros=null,closedAt=null where jobId='job-235'",
    "update ai_jobs set status='failed',adjustedCredits=50000 where id='job-14'",
    "update job_allocations set adjusted=50000 where jobId='job-14' and lotId='extra'",
    "update credit_lots set spent=spent-50000,remaining=50000 where id='extra'",
  ];
  await db.batch(queries.map((q) => db.prepare(q)));
  const result = await report({ page: 10 });
  expect(result.totals).toMatchObject({
    count: 238,
    succeeded: 233,
    failed: 4,
    underReview: 1,
    heldCredits: 200000,
    returnedCredits: 40850000,
    credits: 6550000,
    submitted: 237,
    verified: 202,
    missing: 1,
    profit: null,
  });
  expect(result.pageTotals).toMatchObject({ count: 13, succeeded: 13, credits: 2600000 });
  expect(result.groups.provider.find((g) => g.key === "second")?.totals).toMatchObject({
    count: 3,
    verified: 1,
    submitted: 2,
    missing: 1,
    profit: null,
  });
  expect(result.groups.userId.find((g) => g.key === "u9")?.totals).toEqual((await report({ userId: "u9" })).totals);
  const clip = await report({ model: "clip", provider: "mock", quality: "HD", userId: "u8" });
  expect(result.groups.model.find((g) => g.key === "clip")?.totals).toEqual(clip.totals);
  expect(clip.totals).toMatchObject({
    count: 33,
    failed: 1,
    succeeded: 32,
    credits: 6550000,
    returnedCredits: 50000,
    estimated: 11220000,
  });
  expect(clip.totals.profit).not.toBeNull();
  const { csv } = await admin<{ csv: string }>("POST", path + "export", period);
  expect(csv).toContain('"model","\'+SUM(1)"');
  expect(csv).not.toContain('"+SUM(1)"');
  expect(csv).toContain('"Đang giữ","Đã trả"');
});
