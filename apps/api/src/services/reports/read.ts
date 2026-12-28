import { agentSpend, agentBooks } from "./reconcile.ts";
import { includeAgent, type Spend } from "./agent.ts";
import { cohortSql, serviceSql, kpis, type CohortCounts, type ServiceCounts } from "./kpis.ts";
import { DEFAULT_OFFER } from "../billing/offers.ts";
import { FinancialReport, type ReportFilter, type ReportJob, type ReportOrder } from "@app-hub/contracts";
import { share, summarize, aggregate, type Call } from "./finance.ts";

// Truy vấn cùng một ảnh chụp D1, không tạo danh sách tham số theo số tác vụ.
const owners = `owners as (select id,userId from credit_accounts where appId=?1 and (?2 is null or userId=?2))`;
const calls = `${owners}, managed as (
 select j.id jobId,a.userId,j.createdAt,j.status,coalesce(j.chargedCredits,0)-j.adjustedCredits ledgerCredits,
 case when j.chargedCredits is null then j.heldCredits else 0 end heldCredits,
 case when j.chargedCredits is null then 0 else j.heldCredits-j.chargedCredits+j.adjustedCredits end returnedCredits,json_extract(j.request,'$.capability') kind,
 json_extract(j.snapshot,'$.quality') quality,coalesce(c.model,json_extract(j.snapshot,'$.model')) model,
 coalesce(c.provider,j.provider) provider,coalesce(c.providerAccountId,json_extract(j.snapshot,'$.providerAccountId')) providerAccountId,
 c.externalId,c.submittedAt,c.closedAt,c.verifiedAt,c.unit,c.units,c.source costSource,c.budgetMicros,c.estimatedMicros,c.actualMicros
 from ai_jobs j join owners a on a.id=j.accountId left join provider_calls c on c.jobId=j.id and c.appId=?1
 where j.snapshot is not null and j.createdAt>=?3 and j.createdAt<?4
), selected as (select * from managed m where
 ${["kind", "quality", "model", "provider", "providerAccountId", "jobId"].map((k) => `(json_extract(?5,'$.${k}') is null or m.${k}=json_extract(?5,'$.${k}'))`).join(" and ")}
 and (json_extract(?5,'$.source') is null or exists(select 1 from job_allocations x join credit_lots l on l.id=x.lotId where x.jobId=m.jobId and l.source=json_extract(?5,'$.source'))))`;
// Hoàn liên quan đến tranh chấp đã mất chỉ trừ phần lớn hơn, giống sổ Polar.
// Chỉ gán người mua sau khi đã kiểm tra chủ đơn, kể cả đơn hoàn hết trước lúc cấp.
const orders = `sales as (
 select o.*, o.fulfillment in ('granted','not_granted') and o.id not in (
 select i.orderId from billing_issues i where i.orderId is not null and i.kind='identity_conflict' and i.status='open'
 ) attributed, 'polar:'||o.environment||':'||o.organizationId||':order:'||o.polarOrderId sourceKey,
 coalesce(o.feeCents,case when o.totalCents=0 then 0 else
 (o.totalCents*coalesce(json_extract(f."values",'$.feeEstimateBps'),${DEFAULT_OFFER.feeEstimateBps})+9999)/10000+coalesce(json_extract(f."values",'$.feeEstimateFixedCents'),${DEFAULT_OFFER.feeEstimateFixedCents}) end) baseFee
 from billing_orders o left join billing_offers f on f.id=o.offerId and f.appId=o.appId
 where o.appId=?1 and (?2 is null or o.userId=?2) and o.environment=?6 and o.organizationId=?7 and o.userId is not null and o.paid=1 and o.kind is not null and lower(o.currency)='usd'
), lost as (select d.* from billing_adjustments d join sales s on s.id=d.orderId where d.kind='dispute' and d.status in ('lost','prevented')),
refunds as (select r.orderId,d.polarId,sum(r.amountCents) amount from billing_adjustments r join sales s on s.id=r.orderId
 left join lost d on d.orderId=r.orderId and d.polarId=r.polarDisputeId where r.kind='refund' and r.status='succeeded' group by r.orderId,d.polarId),
adjustments as (select orderId,sum(amount) returned,case when count(*)=count(fee) then sum(fee) end disputeFee from (
select orderId,amount,0 fee from refunds where polarId is null union all
select d.orderId,max(d.amountCents,coalesce(r.amount,0)),d.feeCents from lost d left join refunds r on d.orderId=r.orderId and d.polarId=r.polarId
) group by orderId),
priced as (select s.*,min(s.netCents,max(s.refundedCents,coalesce(d.returned,0))) refunded,
s.baseFee+case when d.orderId is null then 0 else d.disputeFee end fee from sales s left join adjustments d on s.id=d.orderId)`;
const allocations = `with ${calls},${orders}, ranked as (
 select x.*,l.amount,l.reversed,l.source,l.sourceKey,a.userId,
 coalesce(sum(coalesce(x.charged,0)-x.adjusted) over(partition by l.id order by j.createdAt,j.id rows between unbounded preceding and 1 preceding),0) prior
 from job_allocations x join credit_lots l on l.id=x.lotId join owners a on a.id=l.accountId join ai_jobs j on j.id=x.jobId and j.accountId=l.accountId
 where l.id in(select lotId from job_allocations join selected using(jobId)))
select r.*,p.polarOrderId orderId,p.netCents-p.refunded value,p.fee,p.feeCents is null estimated
from ranked r join selected using(jobId) left join priced p on p.sourceKey=r.sourceKey and p.attributed and p.userId=r.userId order by r.jobId,r.ordinal`;
const cash = `with ${owners},${orders}
select p.polarOrderId orderId,case when p.attributed then p.userId end userId,p.kind,p.paidAt,p.netCents*10000 gross,p.refunded*10000 refund,p.fee*10000 fee,p.feeCents is null estimated,
p.reversalTarget,l.amount,l.held,l.spent currentSpent,coalesce((select sum(coalesce(x.charged,0)-x.adjusted) from job_allocations x join ai_jobs j on j.id=x.jobId and j.accountId=l.accountId where x.lotId=l.id and j.createdAt<?4),0) spent,
case when l.expiresAt<?4 or l.revokedAt<?4 then l.expired else 0 end expired,l.reversed,
(select json_group_array(json_object('observedAt',observedAt,'fee',feeCents*10000)) from (select observedAt,feeCents from billing_fee_revisions where orderId=p.id order by observedAt)) revisions
from priced p left join owners a on p.attributed and a.userId=p.userId left join credit_lots l on l.sourceKey=p.sourceKey and l.accountId=a.id
where (?2 is null or p.attributed) and p.paidAt>=?3 and p.paidAt<?4 order by p.paidAt desc,p.id`;
const adoption = `with ${owners},${orders},firsts as (select userId,min(paidAt) at from sales where attributed and kind='pro' group by userId),
success as (select userId,min(finishedAt) at from owners a join ai_jobs j on j.accountId=a.id where j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null and j.status='succeeded' group by userId),
denied as (select a.userId from denied_intents d join owners a on a.id=d.accountId where code='insufficient_credit' and createdAt>=?3 and createdAt<?4)
select (select count(distinct userId) from owners a join credit_lots l on a.id=l.accountId where source='trial' and startsAt>=?3 and startsAt<?4) trial,
(select count(*) from licenses where appId=?1 and (?2 is null or userId=?2) and plan='pro' and createdAt>=?3 and createdAt<?4) manual,
(select count(*) from firsts where at>=?3 and at<?4) firstPro,
(select count(*) from sales where attributed and kind='pro' and billingReason='subscription_cycle' and paidAt>=?3 and paidAt<?4) renewals,
(select count(*) from sales where attributed and kind='topup' and paidAt>=?3 and paidAt<?4) topups,
(select count(*) from success where at>=?3 and at<?4) firstSuccess,
(select count(*) from ai_jobs j join owners a on a.id=j.accountId where j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null and status='failed' and createdAt>=?3 and createdAt<?4) failed,
(select count(*) from denied) denied,(select count(distinct userId) from denied) deniedUsers`;

type Allocation = ReportJob["lots"][number] & {
  jobId: string;
  prior: number;
  value: number | null;
  estimated: number;
};
type Sale = Omit<ReportOrder, "feeChanges"> & {
  revisions: string;
  amount: number | null;
  spent: number;
  reversalTarget: number;
  held: number;
  currentSpent: number;
  estimated: number;
};
export async function readReport(env: Env, app: string, q: ReportFilter, all = false) {
  const db = env.DB;
  const args = [app, q.userId ?? null, Date.parse(q.from), Date.parse(q.to) + 86400000, JSON.stringify(q)];
  const full = [...args, env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID];
  const cutoff = Math.min(Date.now() + 1, Date.parse(q.observeThrough ?? q.to) + 86400000);
  const metrics = (query: string) => db.prepare(`with ${owners},${orders},${query}`).bind(...full, cutoff);
  const result = await db.batch([
    db.prepare(`with ${calls} select * from selected order by createdAt desc,jobId`).bind(...args),
    db.prepare(allocations).bind(...full),
    db.prepare(cash).bind(...full),
    db.prepare(adoption).bind(...full),
    db
      .prepare(
        `with ${calls} select c.jobId,c.actor,c.createdAt as "at",c.previous,c.actualMicros,c.reason,c.reference from report_changes c join selected using(jobId) where c.appId=?1 order by c.createdAt`,
      )
      .bind(...args),
    db.prepare("select scope,target,cycle,limitMicros,enabled from report_rules where appId=?").bind(app),
    db
      .prepare(
        "select r.scope,r.target,r.cycle,r.enabled,a.limitMicros,a.period,a.reason,a.active,a.confirmed,a.estimated,a.pending,a.missing from report_alerts a join report_rules r on a.ruleId=r.id and a.appId=r.appId where a.appId=? order by a.period desc",
      )
      .bind(app),
    metrics(cohortSql),
    metrics(serviceSql),
    db
      .prepare(
        `with ${agentSpend} select jobId,status,billed,estimated,costMicros,pending from agentSpend c
 where appId=?1 and (?2 is null or userId=?2) and startedAt>=?3 and startedAt<?4
 and (json_extract(?5,'$.kind') is null or json_extract(?5,'$.kind')='agent.chat.v1')
 and json_extract(?5,'$.quality') is null and not coalesce(json_extract(?5,'$.missing'),0)
 and ${["model", "provider", "providerAccountId", "jobId"].map((k) => `(json_extract(?5,'$.${k}') is null or c.${k}=json_extract(?5,'$.${k}'))`).join(" and ")}
 and (json_extract(?5,'$.source') is null or exists(select 1 from job_allocations x join credit_lots l on l.id=x.lotId where x.jobId=c.jobId and l.source=json_extract(?5,'$.source')))`,
      )
      .bind(...args),
    db.prepare(agentBooks).bind(app, q.userId ?? null),
    db
      .prepare(
        `with ${calls} select (select count(*) from agent_calls c where c.jobId=s.jobId) n from selected s where kind='agent.chat.v1' and not coalesce(json_extract(?5,'$.missing'),0) order by n`,
      )
      .bind(...args),
  ]);
  const rows = <T>(i: number) => result[i]!.results as T[];
  const lots = new Map<string, ReportJob["lots"]>();
  for (const l of rows<Allocation>(1)) {
    const credits = (l.charged ?? 0) - l.adjusted;
    const paid = l.source === "pro" || l.source === "topup";
    const available = l.amount - l.reversed;
    const parts = lots.get(l.jobId) ?? [];
    parts.push({
      lotId: l.lotId,
      orderId: l.orderId,
      source: l.source,
      held: l.held,
      adjusted: l.adjusted,
      charged: l.charged,
      amount: l.amount,
      reversed: l.reversed,
      revenue:
        !paid || !credits ? 0 : l.value === null || available <= 0 ? null : share(l.value, available, l.prior, credits),
      fee: !paid || !credits ? 0 : l.fee === null ? null : share(l.fee, l.amount, l.prior, credits),
      feeEstimated: paid && !!credits && !!l.estimated && l.fee !== null,
    });
    lots.set(l.jobId, parts);
  }
  const changes = new Map<string, ReportJob["changes"]>();
  for (const { jobId, ...change } of rows<ReportJob["changes"][number] & { jobId: string }>(4))
    changes.set(jobId, [...(changes.get(jobId) ?? []), change]);
  const media = rows<Call>(0).filter((c) => c.kind !== "agent.chat.v1");
  const { jobs, totals: mediaTotals, groups } = summarize(media, lots, changes, q.missing);
  // Chỉ dùng các dòng này để phân bổ doanh thu. Chi phí thuộc ngày gọi, có thể nằm ở kỳ khác.
  const turns = rows<Call>(0)
    .filter((c) => c.kind === "agent.chat.v1")
    .map((c) => ({ ...c, actualMicros: 0 }));
  const { totals, agent } = includeAgent(
    mediaTotals,
    summarize(turns, lots, changes, q.missing).jobs,
    rows<Spend>(9),
    rows<{ issues: number }>(10)[0]!.issues,
    rows<{ n: number }>(11).map((r) => r.n),
  );
  const summary = {
    count: 0,
    net: 0,
    unlinked: 0,
    unattributed: 0,
    allocated: 0,
    residual: 0,
    allocatedFee: 0,
    expiredFee: 0,
    feeResidue: 0,
    fee: 0,
    unknownFees: 0,
    estimatedFees: 0,
    refund: 0,
    unusedFee: 0,
    unused: 0,
    expired: 0,
  };
  const sales = rows<Sale>(2).map((o) => {
    const net = o.gross - o.refund;

    // Giá bán đã giảm theo tiền hoàn. Chỉ chia cho credit chưa bị thu hồi thực tế.
    // Phí không được hoàn theo nên phần của credit đã thu hồi nằm riêng ở đơn.
    const linked = o.amount !== null;
    const reversed = o.reversed ?? 0;
    const available = (o.amount ?? 0) - reversed;
    const unusedCredits = available - o.spent - o.expired;
    const value = (offset: number, count: number) => (available > 0 ? share(net / 10000, available, offset, count) : 0);
    const fee = (offset: number, count: number) =>
      o.fee === null ? null : o.amount ? share(o.fee / 10000, o.amount, offset, count) : 0;
    const allocated = value(0, o.spent),
      expired = value(o.spent, o.expired),
      unused = value(o.spent + o.expired, unusedCredits);
    const residual = net - allocated - unused - expired;
    const allocatedFee = fee(0, o.spent),
      expiredFee = fee(o.spent, o.expired),
      unusedFee = fee(o.spent + o.expired, unusedCredits);
    const feeResidue = o.fee === null ? null : o.fee - (allocatedFee ?? 0) - (expiredFee ?? 0) - (unusedFee ?? 0);
    const unrecovered = linked ? Math.min(Math.max(0, o.reversalTarget - reversed), o.held + o.currentSpent) : 0;
    if (o.userId === null) summary.unattributed += net;
    summary.unlinked += Number(!linked);
    summary.allocated += allocated;
    summary.residual += residual;
    summary.allocatedFee += allocatedFee ?? 0;
    summary.expiredFee += expiredFee ?? 0;
    summary.feeResidue += feeResidue ?? 0;
    summary.unusedFee += unusedFee ?? 0;
    summary.count++;
    summary.net += net;
    summary.refund += o.refund;
    summary.fee += o.fee ?? 0;
    summary.unknownFees += Number(o.fee === null);
    summary.estimatedFees += Number(!!o.estimated && o.fee !== null);
    summary.unused += unused;
    summary.expired += expired;
    return {
      ...o,
      linked,
      reversed,
      unrecovered,
      allocated,
      residual,
      allocatedFee,
      expiredFee,
      feeResidue,
      feeChanges: JSON.parse(o.revisions) as unknown,
      unused,
      unusedFee,
      expired,
      feeEstimated: !!o.estimated && o.fee !== null,
    };
  });
  const start = ((q.page ?? 1) - 1) * 25;
  const page = <T>(values: T[]) => (all ? values : values.slice(start, start + 25));
  return FinancialReport.parse({
    mediaTotals,
    agent,
    jobs: page(jobs),
    orders: page(sales),
    cash: {
      ...summary,
      afterCost:
        summary.unknownFees ||
        totals.missing ||
        totals.running ||
        totals.pending ||
        q.kind ||
        q.quality ||
        q.provider ||
        q.providerAccountId ||
        q.model ||
        q.jobId ||
        q.source ||
        q.missing
          ? null
          : summary.net - summary.fee - totals.confirmed - totals.estimated,
    },
    totals,
    groups,
    pageTotals: aggregate(page(jobs)),
    adoption: rows(3)[0],
    kpis: kpis(env.POLAR_ENVIRONMENT, cutoff, rows<CohortCounts>(7)[0]!, rows<ServiceCounts>(8)),
    rules: rows<{ enabled: number }>(5).map((r) => ({
      ...r,
      enabled: !!r.enabled,
    })),
    alerts: rows<{ enabled: number; active: number }>(6).map((a) => ({
      ...a,
      enabled: !!a.enabled,
      active: !!a.active,
    })),
  });
}
