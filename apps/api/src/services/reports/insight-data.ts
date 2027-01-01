import { TEST_MS } from "../agent/daily.ts";
import { billingProviderNames, type InsightDetail, type InsightFilter } from "@app-hub/contracts";
import { paidOrders } from "./orders.ts";

export type Actor = { userId: string; email: string; balance: number | null };
export type Job = Actor &
  Pick<
    InsightDetail["jobs"][number],
    "jobId" | "createdAt" | "kind" | "plan" | "status" | "provider" | "model" | "unit" | "units"
  > & {
    providerAccountId: string;
    heldCredits: number;
    chargedCredits: number | null;
    adjustedCredits: number;
    actualMicros: number | null;
    estimatedMicros: number | null;
    budgetMicros: number | null;
    submitted: number;
    closedAt: number | null;
  };
export type UsageCall = {
  jobId: string;
  at: number;
  status: string;
  billed: number;
  estimated: number;
  input: number;
  cached: number;
  output: number;
  cost: number;
  pending: number;
};
export type Allocation = {
  jobId: string;
  lotId: string;
  source: string;
  sourceKey: string;
  amount: number;
  reversed: number;
  prior: number;
  credits: number;
  held: number;
  returned: number;
};
export type Sale = Omit<Actor, "userId"> & {
  userId: string | null;
  sourceKey: string;
  orderId: string;
  kind: string;
  channel: string;
  at: number;
  currency: "VND" | "USD";
  amountMinor: number;
  refundMinor: number;
  feeMinor: number | null;
  estimated: number;
  vndPerUsd: number | null;
  credits: number;
};
export type Internal = Pick<
  Job,
  "kind" | "provider" | "model" | "providerAccountId" | "status" | "createdAt" | "actualMicros" | "estimatedMicros"
> & { pending: number; calls: number; tokens: number };

// Cùng một ảnh chụp cho cả kỳ. Không nối trực tiếp các lần gọi với từng lô của tin nhắn.
const owners = `owners as (select a.id accountId,a.userId,u.email,a.balance from credit_accounts a join user u on u.id=a.userId
 where a.appId=?1 and (?2 is null or a.userId=?2) and (instr(lower(u.email),lower(?5)) or instr(lower(a.userId),lower(?5))))`;
const selected = `${owners}, selected as (
 select j.id jobId,a.userId,a.email,a.balance,j.accountId,j.createdAt,j.status,j.heldCredits,j.chargedCredits,j.adjustedCredits,
 coalesce(json_extract(j.request,'$.capability'),'unknown') kind,coalesce(json_extract(j.snapshot,'$.plan'),'unknown') plan,
 coalesce(c.model,json_extract(j.snapshot,'$.model'),'unknown') model,coalesce(c.provider,j.provider) provider,
 coalesce(c.providerAccountId,json_extract(j.snapshot,'$.providerAccountId'),'unknown') providerAccountId,
 c.unit,c.units,c.actualMicros,c.estimatedMicros,c.budgetMicros,c.closedAt,
 c.submittedAt is not null and c.source is not 'unsubmitted' submitted
 from ai_jobs j join owners a on j.accountId=a.accountId left join provider_calls c on c.jobId=j.id and c.appId=?1
 where j.snapshot is not null and ((j.createdAt>=?3 and j.createdAt<?4)
 or j.id in(select jobId from agent_calls where startedAt>=?3 and startedAt<?4)))`;
// prior phải tính cả các lượt trước kỳ và các lượt bị ẩn bởi bộ lọc.
const allocations = `with ${selected}, ranked as (
 select x.jobId,l.id lotId,l.source,l.sourceKey,l.amount,l.reversed,x.ordinal,
 coalesce(x.charged,0)-x.adjusted credits,case when x.charged is null then x.held else 0 end held,
 coalesce(x.held-x.charged+x.adjusted,0) returned,
 coalesce(sum(coalesce(x.charged,0)-x.adjusted) over(partition by l.id order by j.createdAt,j.id rows between unbounded preceding and 1 preceding),0) prior
 from job_allocations x join credit_lots l on l.id=x.lotId join owners a on a.accountId=l.accountId
 join ai_jobs j on j.id=x.jobId and j.accountId=l.accountId
 where l.id in(select lotId from job_allocations join selected using(jobId)))
 select r.* from ranked r join selected using(jobId) order by r.jobId,r.ordinal`;
const names = Object.entries(billingProviderNames);
const providerLabel = `case p.provider ${names.map(([id, name]) => `when '${id}' then '${name}'`).join(" ")} end`;
// Kênh nhập tay trùng tên kênh tự động thì ghi rõ, để hai nguồn không gộp vào nhau.
const ownChannel = `(${names.map(([, name]) => `g.payment->>'$.channel' like '${name} · %'`).join(" or ")})`;
// Đơn cũ có thể cấp lô được tiêu hôm nay. Không gán tiền đang tranh chấp danh tính cho người mua.
const sales = `with ${selected},${paidOrders(true)},
 used as (select distinct l.sourceKey from selected j join job_allocations x using(jobId) join credit_lots l on l.id=x.lotId and j.accountId=l.accountId),
 invoices as (
 select p.sourceKey,p.polarOrderId orderId,case when p.attributed then p.userId end userId,p.kind,
 ${providerLabel} || case when p.kind='topup' then ' · Nạp thêm' when p.billingReason='subscription_cycle' then ' · Gia hạn' else ' · Pro' end channel,
 p.paidAt at,'USD' currency,p.netCents amountMinor,p.refunded refundMinor,p.fee feeMinor,p.feeCents is null estimated,null vndPerUsd,p.credits
 from priced p where ((p.paidAt>=?3 and p.paidAt<?4) or p.sourceKey in used) and (?2 is null or p.attributed)
 union all
 select 'manual:'||g.requestKey,coalesce(json_extract(g.payment,'$.reference'),g.requestKey),
 case when g.receivedAt is not null then g.recipientId end,
 case when g.payment is null then 'gift' when g.credits=0 then 'license' else 'manual' end,
 case when ${ownChannel} then 'Ngoài hệ thống · '|| (g.payment->>'$.channel') else coalesce(g.payment->>'$.channel','Quà tặng') end,g.createdAt,
 coalesce(json_extract(g.payment,'$.currency'),'USD'),coalesce(json_extract(g.payment,'$.amountMinor'),0),0,
 case when g.payment is null then 0 else f.feeMinor end,0,f.vndPerUsd,g.credits
 from manual_grants g left join manual_sale_finance f on f.requestKey=g.requestKey and f.appId=g.appId
 where g.appId=?1 and g.cancelledAt is null and (?2 is null or g.recipientId=?2)
 and ((g.payment is not null and g.createdAt>=?3 and g.createdAt<?4) or 'manual:'||g.requestKey in used))
 select i.*,u.email,a.balance from invoices i left join user u on u.id=i.userId
 left join credit_accounts a on a.userId=i.userId and a.appId=?1
 where (?5='' or instr(lower(u.email),lower(?5)) or instr(lower(i.userId),lower(?5))) order by i.at desc,i.orderId`;

export async function insightData(env: Env, app: string, q: InsightFilter) {
  const start = Date.parse(q.from),
    end = Date.parse(q.to) + 86400000;
  const args = [app, q.userId ?? null, start, end, q.search ?? ""];
  const db = env.DB;
  const results = await db.batch([
    db.prepare(`with ${selected} select * from selected order by createdAt desc,jobId`).bind(...args),
    db.prepare(allocations).bind(...args),
    db.prepare(sales).bind(...args, env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID),
    db
      .prepare(
        `with ${owners} select c.jobId,c.startedAt as "at",c.status,c.billed,c.estimated,c.inputTokens input,
  c.cachedTokens cached,c.outputTokens output,c.costMicros cost,case when c.status='running' then c.reservedMicros else 0 end pending
  from agent_calls c join ai_jobs j on j.id=c.jobId join owners a on a.accountId=j.accountId
  where c.startedAt>=?3 and c.startedAt<?4 order by c.jobId,c.ordinal`,
      )
      .bind(...args),
    db
      .prepare(
        `with tests as (select 'agent.chat.v1' kind,provider,model,providerAccountId,'test' status,createdAt,costMicros,
  coalesce((select sum(value->>'$.calls') from json_each(checks)),0) calls,
  coalesce((select sum(coalesce(value->>'$.inputTokens',0)+coalesce(value->>'$.outputTokens',0)) from json_each(checks)),0) tokens,
  exists(select 1 from json_each(checks) where json_extract(value,'$.estimated')) estimated,
  case when finishedAt is null and createdAt>unixepoch()*1000-${TEST_MS} then max(0,reservedMicros-costMicros) else 0 end pending
  from agent_tests where appId=?1 and createdAt>=?2 and createdAt<?3)
  select kind,provider,model,providerAccountId,status,createdAt,case when not estimated then costMicros end actualMicros,
  case when estimated then costMicros end estimatedMicros,pending,calls,tokens from tests
  union all select kind,provider,model,providerAccountId,status,createdAt,actualMicros,estimatedMicros,0,1,0
  from trial_spend where appId=?1 and createdAt>=?2 and createdAt<?3 and status<>'unsubmitted'`,
      )
      .bind(app, start, end),
  ]);
  const rows = <T>(i: number) => results[i]!.results as T[];
  return {
    start,
    end,
    jobs: rows<Job>(0),
    lots: rows<Allocation>(1),
    sales: rows<Sale>(2),
    calls: rows<UsageCall>(3),
    internal: rows<Internal>(4),
  };
}
