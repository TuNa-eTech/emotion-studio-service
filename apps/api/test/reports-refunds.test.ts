import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { FinancialReport } from "@app-hub/contracts";
import { admin } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";

const path = "/apps/p8-report/reports/";
const period = { from: "2026-01-01", to: "2026-02-28" };
async function report(filter = {}) {
  return FinancialReport.parse(await admin("POST", path + "query", { ...period, ...filter }));
}
const run = async (...queries: string[]) => env.DB.batch(queries.map((q) => env.DB.prepare(q)));

it("hoàn $2 và thu hồi 400.000 credit không làm mất $1,20 từ số còn lại", async () => {
  await run(
    ...reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID),
    "update job_allocations set adjusted=charged where lotId='extra' and ordinal=0 and jobId!='job-15'",
    "update ai_jobs set adjustedCredits=chargedCredits where id in (select jobId from job_allocations where adjusted>0)",
    "update billing_orders set refundedCents=200,reversalTarget=400000,reversedCredits=400000 where id='extra'",
    "update credit_lots set spent=200000,reversed=400000,remaining=400000 where id='extra'",
  );
  const data = await report();
  const sale = data.orders.find((o) => o.orderId === "extra")!;
  const usage = (await report({ source: "topup" })).jobs
    .flatMap((j) => j.lots)
    .filter((l) => l.lotId === "extra")
    .reduce((v, l) => v + (l.revenue ?? 0), 0);
  expect({ net: sale.gross - sale.refund, usage, unused: sale.unused }).toEqual({
    net: 3000000,
    usage: 1000000,
    unused: 2000000,
  });
  expect(sale).toMatchObject({
    allocated: 1000000,
    allocatedFee: 166000,
    unusedFee: 332000,
    feeResidue: 332000,
    residual: 0,
  });
  async function verify() {
    const { orders, cash } = await report();
    for (const o of orders) {
      expect(o.allocated + o.unused + o.expired + o.residual).toBe(o.gross - o.refund);
      expect(o.allocatedFee! + o.unusedFee! + o.expiredFee! + o.feeResidue!).toBe(o.fee);
    }
    expect(cash.allocated + cash.unused + cash.expired + cash.residual).toBe(cash.net);
    expect(cash.allocatedFee + cash.unusedFee + cash.expiredFee + cash.feeResidue).toBe(cash.fee);
    return orders.find((o) => o.orderId === "extra")!;
  }
  // Không thể thu hồi hết vì đã tiêu, phí của phần đã dùng vẫn theo đúng tác vụ.
  await run(
    "update billing_orders set refundedCents=499,reversalTarget=998000,reversedCredits=800000 where id='extra'",
    "update credit_lots set reversed=800000,remaining=0 where id='extra'",
  );
  expect(await verify()).toMatchObject({ unrecovered: 198000, allocated: 10000, feeResidue: 664000 });
  await run("update billing_orders set refundedCents=500,reversalTarget=1000000 where id='extra'");
  expect(await verify()).toMatchObject({ allocated: 0, unused: 0, residual: 0, unrecovered: 200000 });
  await run("update credit_lots set sourceKey='unmatched' where id='extra'");
  expect(await verify()).toMatchObject({ linked: false, feeResidue: 830000 });
  const mixed = await report({ jobId: "job-14" });
  expect(mixed.jobs[0]).toMatchObject({ revenue: null, profit: null });
  expect(mixed.totals.unknownRevenue).toBe(1);
  await run("update billing_orders set refundedCents=200 where id='extra'");
  expect(await verify()).toMatchObject({ linked: false, residual: 3000000, unused: 0 });
  // Khoản còn lại khi mẫu số bằng 0 chỉ thuộc đơn.
  await run(
    "update job_allocations set adjusted=charged where lotId='extra'",
    "update ai_jobs set adjustedCredits=100000 where id in ('job-14','job-15')",
    "update credit_lots set sourceKey=(select 'polar:sandbox:'||organizationId||':order:extra' from billing_orders where id='extra'),reversed=1000000,spent=0 where id='extra'",
  );
  expect(await verify()).toMatchObject({ linked: true, residual: 3000000, feeResidue: 830000 });
  await run("update billing_orders set refundedCents=500,reversedCredits=1000000 where id='extra'");
  expect(await verify()).toMatchObject({ linked: true, residual: 0, allocated: 0, unused: 0, feeResidue: 830000 });
});
