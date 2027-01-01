import type { FinancialReport } from "@app-hub/contracts";

// Dùng cùng ảnh chụp D1 với báo cáo tiền. ?8 là mốc loại trừ, kể cả khi lọc ngày cuối hôm nay.
const base = `paid as (
 select * from sales where attributed and netCents>0 and paidAt<?8
), periods as (
 select o.userId,o.id,o.billingReason,o.polarSubscriptionId,p.startsAt,p.endsAt,
 max(o.paidAt,o.grantedAt,p.startsAt) activeFrom,min(p.endsAt,coalesce(p.endedAt,p.endsAt)) activeTo
 from paid o join billing_periods p on p.orderId=o.id and p.environment=o.environment and p.polarSubscriptionId=o.polarSubscriptionId
 where o.kind='pro' and o.grantedAt<?8 and p.createdAt<?8 and p.startsAt<p.endsAt
), funding as (
 select x.jobId,min(case when l.source in ('trial','manual') then l.source
 when p.id is not null then 'paid' else 'unknown' end) low,
 max(case when l.source in ('trial','manual') then l.source
 when p.id is not null then 'paid' else 'unknown' end) high
 from job_allocations x join credit_lots l on l.id=x.lotId join owners a on a.id=l.accountId
 join ai_jobs j on j.id=x.jobId and j.accountId=a.id and j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null and j.createdAt>=?3 and j.createdAt<?8
 left join paid p on p.userId=a.userId and p.sourceKey=l.sourceKey and p.kind=l.source and p.grantedAt<=j.createdAt
 group by x.jobId
), activeJobs as (
 select distinct j.id jobId from periods p join owners a on a.userId=p.userId
 join ai_jobs j on j.accountId=a.id and j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null and j.createdAt>=p.activeFrom and j.createdAt<p.activeTo
 where j.createdAt>=?3 and j.createdAt<?8
), jobs as (
 select j.id,a.userId,j.createdAt,j.finishedAt,j.status,j.heldCredits,j.chargedCredits,
 case when coalesce(c.provider,j.provider) in ('simulated','mock') then 'simulated'
 when f.low=f.high and f.low in ('manual','trial') then f.low
 when active.jobId is not null and f.low='paid' and f.high='paid' and json_extract(j.snapshot,'$.plan')='pro' and coalesce(c.provider,j.provider) in ('vilao','runway','custom') then 'paid'
 else 'unknown' end segment
 from owners a join ai_jobs j on j.accountId=a.id left join funding f on f.jobId=j.id
 left join activeJobs active on active.jobId=j.id
 left join provider_calls c on c.jobId=j.id and c.appId=?1
 where j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null and j.createdAt>=?3 and j.createdAt<?8
)`;

export const cohortSql = `${base}, starts as (
 select userId,min(createdAt) at from billing_checkouts where appId=?1 and (?2 is null or userId=?2)
 and environment=?6 and (provider<>'polar' or organizationId=?7) and kind='pro' and polarCheckoutId is not null and createdAt<?8 group by userId
), firsts as (
 select *,row_number() over(partition by userId order by paidAt,polarCreatedAt,id) seq from paid where kind='pro'
), checkoutGroup as (
 select s.userId,f.id from starts s left join firsts f on f.userId=s.userId and f.seq=1 and f.billingReason='subscription_create' and f.paidAt>=s.at
 where s.at>=?3 and s.at<?4
), buyers as (
 select f.userId,p.id,p.endsAt,p.activeFrom,p.activeTo from firsts f left join periods p on p.id=f.id
 where f.seq=1 and f.paidAt>=?3 and f.paidAt<?4 and f.billingReason='subscription_create'
), shortage as (
 select a.userId,min(d.createdAt) at from denied_intents d join owners a on a.id=d.accountId
 join periods p on p.userId=a.userId and d.createdAt>=p.activeFrom and d.createdAt<p.activeTo
 where d.code='insufficient_credit' and d.createdAt>=?3 and d.createdAt<?4 and d.createdAt<?8 group by a.userId
), topups as (
 select distinct o.id,o.userId,o.paidAt from paid o join periods p on p.userId=o.userId
 and o.paidAt>=p.activeFrom and o.paidAt<p.activeTo where o.kind='topup' and o.paidAt>=?3
), due as (
 select case
 when next.id is not null then 'paid'
 when s.periodEnd=p.endsAt and s.cancelAtPeriodEnd=1 and s.status not in ('past_due','unpaid') then 'canceled'
 when s.status in ('past_due','unpaid') and (s.periodEnd=p.endsAt or s.periodStart=p.endsAt) then 'issue'
 else 'pending' end outcome
 from periods p left join periods next on next.userId=p.userId and next.polarSubscriptionId=p.polarSubscriptionId
 and next.startsAt=p.endsAt and next.billingReason='subscription_cycle'
 left join billing_subscriptions s on s.appId=?1 and s.environment=?6 and (s.provider<>'polar' or s.organizationId=?7)
 and s.userId=p.userId and s.polarSubscriptionId=p.polarSubscriptionId
 and s.updatedAt<?8 and s.updatedAt>=p.endsAt
 where p.endsAt>=?3 and p.endsAt<?4 and p.endsAt<?8
)
select
 (select count(*) from checkoutGroup) checkouts,(select count(id) from checkoutGroup) converted,
 (select count(*) from buyers where endsAt<=?8) observed,
 (select count(*) from buyers where endsAt>?8) incomplete,
 (select count(*) from buyers where id is null) missingPeriod,
 (select count(distinct b.userId) from buyers b join jobs j on b.userId=j.userId and j.segment='paid'
 where b.endsAt<=?8 and j.status='succeeded' and j.createdAt>=b.activeFrom and j.finishedAt>=j.createdAt and j.finishedAt<b.activeTo) activated,
 (select count(*) from shortage) short,
 (select count(distinct s.userId) from shortage s join topups t on s.userId=t.userId and t.paidAt>s.at) recovered,
 (select count(distinct userId) from topups where paidAt<?4) paidTopupUsers,
 (select count(*) from due where outcome='paid') renewed,(select count(*) from due where outcome='issue') paymentIssues,
 (select count(*) from due where outcome='canceled') canceled,(select count(*) from due where outcome='pending') pending`;

// Chỉ tính hoàn lúc thất bại và điều chỉnh đã ghi sổ. Không coi khoản giữ thừa của lượt thành công là hoàn.
export const serviceSql = `${base}, adjustmentsBeforeCutoff as (
 select distinct e.jobId from credit_entries e join owners a on a.id=e.accountId
 where e.kind='adjustment' and e.amount>0 and e.createdAt>=?3 and e.createdAt<?8
), settled as (
 select j.*,j.status in ('succeeded','failed') and j.finishedAt>=j.createdAt and j.finishedAt<?8 done,
 e.jobId is not null adjusted
 from jobs j left join adjustmentsBeforeCutoff e on e.jobId=j.id where j.createdAt<?4
), timed as (
 select segment,finishedAt-createdAt ms,row_number() over(partition by segment order by finishedAt-createdAt) rank,
 count(*) over(partition by segment) n from settled where done and status='succeeded'
), latency as (
 select segment,count(*) samples,max(case when rank=(n+1)/2 then ms end) p50Ms,
 max(case when rank=(95*n+99)/100 then ms end) p95Ms from timed group by segment
)
select segment,count(*) jobs,total(done) closed,total(done and status='succeeded') successes,
 total(done and heldCredits>0 and chargedCredits is not null) eligible,
 total(done and heldCredits>0 and chargedCredits is not null and (adjusted or (status='failed' and chargedCredits<heldCredits))) refunded,
 sum(status='needs_review') needsReview,coalesce(samples,0) samples,p50Ms,p95Ms
 from settled left join latency using(segment) group by segment order by segment`;

type Kpis = FinancialReport["kpis"];
export type CohortCounts = Record<
  | "checkouts"
  | "converted"
  | "observed"
  | "incomplete"
  | "missingPeriod"
  | "activated"
  | "short"
  | "recovered"
  | "paidTopupUsers"
  | "renewed"
  | "paymentIssues"
  | "canceled"
  | "pending",
  number
>;
export type ServiceCounts = Omit<Kpis["services"][number], "success" | "refund"> &
  Record<"successes" | "closed" | "refunded" | "eligible", number>;
function rate(numerator: number, denominator: number) {
  return { numerator, denominator, ratio: denominator ? numerator / denominator : null };
}
export function kpis(
  environment: Kpis["environment"],
  cutoffExclusive: number,
  c: CohortCounts,
  rows: ServiceCounts[],
): Kpis {
  const resolved = c.renewed + c.canceled + c.paymentIssues;
  return {
    environment,
    currency: "USD",
    cutoffExclusive,
    conversion: rate(c.converted, c.checkouts),
    activation: rate(c.activated, c.observed),
    incomplete: c.incomplete,
    missingPeriod: c.missingPeriod,
    shortageTopup: rate(c.recovered, c.short),
    paidTopupUsers: c.paidTopupUsers,
    renewal: rate(c.renewed, resolved),
    due: resolved + c.pending,
    canceled: c.canceled,
    paymentIssues: c.paymentIssues,
    pending: c.pending,
    services: rows.map(({ successes, closed, refunded, eligible, ...rest }) => ({
      ...rest,
      success: rate(successes, closed),
      refund: rate(refunded, eligible),
    })),
  };
}
