import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  FinancialReport,
  CostPreview,
  type ReportFilter,
} from "@app-hub/contracts";
import { admin, publicFetch } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";
import { refreshAlerts } from "../src/services/reports/reconcile.ts";

const path = "/apps/p8-report/reports/";
const period = { from: "2026-01-01", to: "2026-02-28" };
const jan = { ...period, to: "2026-01-31" };
async function report(filter: Partial<ReportFilter> = {}) {
  return FinancialReport.parse(
    await admin("POST", path + "query", { ...period, ...filter }),
  );
}
it("đối chiếu hai tháng trên D1, giữ giá vốn khi hoàn, cảnh báo và quyền riêng", async () => {
  const db = env.DB;
  await db.batch(
    reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID).map((q) =>
      db.prepare(q),
    ),
  );
  const both = await report();
  expect(both.totals).toMatchObject({
    profit: 10630000,
    count: 238,
    verified: 205,
    credits: 6600000,
  });
  expect(both.jobs).toHaveLength(25);
  expect(both.adoption).toMatchObject({
    firstPro: 1,
    renewals: 1,
    denied: 1,
    topups: 1,
  });
  expect((await report({ page: 10 })).jobs).toHaveLength(13);
  expect((await report({ from: "2026-02-01" })).totals.profit).toBe(6056000);
  const first = await report(jan);
  expect(first.totals).toMatchObject({
    profit: 4574000,
    fee: 1316000,
    revenue: 10990000,
  });
  expect(first.cash.net).toBe(14990000);
  expect(first.jobs[0]?.lots).toHaveLength(2);
  expect(
    (
      await report({
        model: "clip",
        provider: "mock",
        userId: "u8",
        quality: "HD",
        kind: "video.generate.v1",
      })
    ).totals.count,
  ).toBe(33);
  expect((await report({ source: "topup" })).totals.count).toBe(6);
  expect((await report({ userId: "another" })).totals.count).toBe(0);
  const { csv } = await admin<{ csv: string }>("POST", path + "export", period);
  expect(csv).toContain("'=test");
  expect(csv.match(/"job-/g)).toHaveLength(238);
  await admin("POST", path + "rules", {
    cycle: "month",
    scope: "providerAccountId",
    target: "acc",
    limitMicros: 5150000,
    enabled: true,
  });
  expect(
    (await report()).alerts.filter((a) => a.period === "2026-01"),
  ).toHaveLength(0);
  const lines = [1, 2, 3].map((i) => ({
    reference: "invoice",
    provider: "mock",
    providerAccountId: "acc",
    externalId: "ext-" + i,
    jobId: "job-" + i,
    actualMicros: 380000,
  }));
  const data = { lines, reason: "Hóa đơn thử" };
  const bad = { ...data, lines: [{ ...lines[0], providerAccountId: "other" }] };
  expect(
    CostPreview.parse(await admin("POST", path + "preview", bad)).rows[0]
      ?.state,
  ).toBe("unmatched");
  const { revision } = CostPreview.parse(
    await admin("POST", path + "preview", data),
  );
  await admin("POST", path + "apply", { ...data, revision: "wrong" }, 409);
  for (const count of [3, 0])
    expect(await admin("POST", path + "apply", { ...data, revision })).toEqual({
      count,
    });
  await refreshAlerts(db);
  const revised = await report(jan);
  expect(revised.alerts.filter((a) => a.period === "2026-01")).toHaveLength(1);
  expect(revised.totals).toMatchObject({ credits: 3000000, profit: 4454000 });
  expect(revised.jobs.at(-1)?.changes).toHaveLength(1);
  await db
    .prepare(
      "update billing_orders set feeCents=120,refundedCents=100 where id='jan'",
    )
    .run();
  expect((await report(jan)).totals.profit).toBe(3404000);
  await db
    .prepare(
      "update provider_calls set estimatedMicros=null where jobId='job-4'",
    )
    .run();
  await refreshAlerts(db);
  expect((await report({ missing: true })).totals).toMatchObject({
    count: 1,
    profit: null,
  });
  expect((await report()).alerts.some((a) => a.reason === "missing")).toBe(
    true,
  );
  expect(
    (await publicFetch("/api" + path + "query", { method: "POST" })).status,
  ).not.toBe(200);
  const before = env.AI_ADMIN_GRANTS;
  try {
    env.AI_ADMIN_GRANTS = JSON.stringify({
      "editor@example.com": { another: ["view"] },
    });
    await admin("POST", path + "query", period, 403);
    env.AI_ADMIN_GRANTS = JSON.stringify({
      "editor@example.com": { p8: ["view"] },
    });
    await report();
    await admin("POST", path + "export", period, 403);
    await admin("POST", path + "preview", data, 403);
  } finally {
    env.AI_ADMIN_GRANTS = before;
  }
});
