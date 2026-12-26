import { kpiFixture } from "./fixtures/reports-kpi.ts";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { FinancialReport, type ReportFilter } from "@app-hub/contracts";
import { admin } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";

const range = { from: "2026-01-01", to: "2026-01-31", observeThrough: "2026-03-01" };
async function query(filter: Partial<ReportFilter> = {}) {
  const report = FinancialReport.parse(await admin("POST", "/apps/p8-report/reports/query", { ...range, ...filter }));
  return report.kpis;
}
it("chốt theo UTC, chỉ dùng bằng chứng có trước mốc quan sát", async () => {
  const db = env.DB;
  await db.batch(reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID).map((q) => db.prepare(q)));
  const empty = await query({ userId: "absent" });
  expect(empty.conversion).toEqual({ numerator: 0, denominator: 0, ratio: null });
  expect(empty.renewal.ratio).toBeNull();
  expect(empty.services).toEqual([]);
  const run = (...queries: string[]) => db.batch(queries.map((q) => db.prepare(q)));
  await run(...kpiFixture());
  const data = await query();
  expect(data).toMatchObject({
    environment: "sandbox",
    currency: "USD",
    conversion: { numerator: 3, denominator: 3, ratio: 1 },
    activation: { numerator: 1, denominator: 4, ratio: 0.25 },
    shortageTopup: { numerator: 1, denominator: 1, ratio: 1 },
    paidTopupUsers: 1,
    renewal: { numerator: 1, denominator: 3, ratio: 1 / 3 },
    canceled: 1,
    paymentIssues: 1,
    pending: 1,
    due: 4,
  });
  expect(data.services.find((s) => s.segment === "paid")).toMatchObject({
    jobs: 5,
    success: { numerator: 3, denominator: 4, ratio: 0.75 },
    refund: { numerator: 2, denominator: 4, ratio: 0.5 },
    needsReview: 1,
    samples: 3,
    p50Ms: 500,
    p95Ms: 900,
  });
  expect(data.services.find((s) => s.segment === "simulated")?.jobs).toBe(10);
  const early = await query({ observeThrough: "2026-01-31" });
  expect(early).toMatchObject({ renewal: { numerator: 0, denominator: 2, ratio: 0 }, pending: 2 });
  expect(early.services.find((s) => s.segment === "paid")?.refund.ratio).toBe(0.25);
  const partial = await query({ to: "2026-01-15", observeThrough: "2026-01-15" });
  expect(partial).toMatchObject({ activation: { ratio: null }, incomplete: 4, due: 0 });
  expect(await query({ userId: "u9" })).toMatchObject({
    conversion: { denominator: 1 },
    activation: { ratio: 0 },
    shortageTopup: { ratio: null },
    canceled: 1,
    services: [],
  });
  expect(await query({ userId: "u11" })).toMatchObject({ conversion: { denominator: 0 }, pending: 1 });
  expect(await query({ from: "2026-01-02", userId: "u8" })).toMatchObject({ conversion: { denominator: 0 } });
  expect(JSON.stringify(data)).not.toContain("sub8");
  await run(
    "update billing_orders set paidAt=paidAt-100 where id='extra'",
    "update billing_orders set currency='eur' where id='order9'",
    "update billing_orders set organizationId='different' where id='order10'",
    "update billing_orders set appId=null where id='order11'",
    "update billing_orders set refundedCents=999 where id='jan'",
    "update billing_periods set endedAt=startsAt where id='first'",
  );
  expect(await query()).toMatchObject({
    conversion: { numerator: 1, denominator: 3 },
    activation: { numerator: 0, denominator: 1 },
    due: 1,
    shortageTopup: { denominator: 0 },
  });
  await run("update billing_periods set endedAt=null where id='first'");
  expect((await query()).shortageTopup).toEqual({ numerator: 0, denominator: 1, ratio: 0 });
  for (const segment of ["manual", "trial"]) {
    await run(`update credit_lots set source='${segment}' where id='jan'`);
    const separate = await query();
    expect(separate.activation.numerator).toBe(0);
    expect(separate.services.find((s) => s.segment === segment)?.jobs).toBe(5);
  }
  await run("update credit_lots set source='pro' where id='jan'", "update provider_calls set provider='simulated'");
  expect((await query()).activation.numerator).toBe(0);
  await run("delete from billing_periods where id='first'");
  expect(await query()).toMatchObject({ missingPeriod: 1, activation: { ratio: null } });
  await admin("POST", "/apps/p8-report/reports/query", { ...range, observeThrough: "2026-01-30" }, 400);
});
