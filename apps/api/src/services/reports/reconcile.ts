import { TEST_MS } from "../agent/daily.ts";
import { validExternalId } from "../../ai/media-provider.ts";
import { CostPreview, type CostImport, type ReportRule } from "@app-hub/contracts";
import { AppError } from "../../lib/errors.ts";

// Không suy ra chi phí từ hóa đơn gộp. Chỉ nhận mã tác vụ đã gửi và đã đóng.
const join = `from json_each(?1) i
join provider_calls c on c.appId=?2 and c.jobId=i.value->>'$.jobId'
and c.provider=i.value->>'$.provider' and c.providerAccountId=i.value->>'$.providerAccountId'
and c.externalId=i.value->>'$.externalId' and c.submittedAt is not null and c.closedAt is not null
join ai_jobs j on j.id=c.jobId and j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null
join credit_accounts a on a.id=j.accountId and a.appId=c.appId`;
export async function preview(db: D1Database, app: string, { lines, reason }: CostImport) {
  const result = await db
    .prepare(
      `select c.jobId,c.actualMicros,c.verifiedAt,r.actualMicros prior ${join}
left join report_changes r on r.jobId=c.jobId and r.appId=c.appId and r.reference=i.value->>'$.reference' order by i.key`,
    )
    .bind(JSON.stringify(lines), app)
    .all<{
      jobId: string;
      actualMicros: number | null;
      prior: number | null;
      verifiedAt: number | null;
    }>();
  const index = new Map(result.results.map((r) => [r.jobId, r]));
  const rows = lines.map((line) => {
    const call = index.get(line.jobId);
    const state =
      !call || !validExternalId(line.externalId)
        ? "unmatched"
        : call.prior !== null
          ? call.prior === line.actualMicros
            ? "duplicate"
            : "conflict"
          : "matched";
    return {
      ...line,
      previous: call?.actualMicros ?? null,
      state,
      version: call?.verifiedAt ?? null,
    };
  });
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([app, reason, rows])));
  return CostPreview.parse({ rows, revision: new Uint8Array(hash).toHex() });
}
export async function applyCosts(db: D1Database, app: string, actor: string, input: CostImport & { revision: string }) {
  const { rows, revision } = await preview(db, app, input);
  const changed = rows.filter((r) => r.state === "matched");
  if (rows.some((r) => r.state === "conflict" || r.state === "unmatched"))
    throw new AppError("invalid_state", "Tách các dòng sai mã hoặc xung đột trước khi xác nhận");
  if (!changed.length) return { count: 0 };
  if (input.revision !== revision) throw new AppError("conflict", "Chi phí thay đổi, hãy xem trước lại");
  const json = JSON.stringify(changed),
    now = Date.now();
  try {
    await db.batch([
      db
        .prepare(
          `insert into report_changes(id,appId,jobId,actor,reason,reference,previous,actualMicros,createdAt)
select lower(hex(randomblob(16))),c.appId,c.jobId,?3,?4,i.value->>'$.reference',c.actualMicros,i.value->>'$.actualMicros',?5 ${join}
where c.actualMicros is (i.value->>'$.previous') and c.verifiedAt is (i.value->>'$.version')`,
        )
        .bind(json, app, actor, input.reason, now),
      db.prepare("insert into batch_guards(stale) select 1 where changes()<>?").bind(changed.length),
      db
        .prepare(
          `update provider_calls as c set actualMicros=i.value->>'$.actualMicros',source='review',verifiedAt=?3 from json_each(?1) i where c.appId=?2 and c.jobId=i.value->>'$.jobId'`,
        )
        .bind(json, app, now),
    ]);
  } catch (e) {
    if (String(e).includes("studio_stale") || String(e).includes("UNIQUE"))
      throw new AppError("conflict", "Dữ liệu thay đổi, hãy xem lại");
    throw e;
  }
  await refreshAlerts(db, app);
  return { count: changed.length };
}

export async function saveRule(db: D1Database, app: string, actor: string, r: ReportRule) {
  await db
    .prepare(
      `insert into report_rules (id,appId,scope,target,cycle,limitMicros,enabled,actor,createdAt)
values (?,?,?,?,?,?,?,?,?) on conflict(appId,cycle,scope,target) do update set limitMicros=excluded.limitMicros,enabled=excluded.enabled,actor=excluded.actor,createdAt=excluded.createdAt`,
    )
    .bind(crypto.randomUUID(), app, r.scope, r.target, r.cycle, r.limitMicros, Number(r.enabled), actor, Date.now())
    .run();
  await refreshAlerts(db, app);
  return { count: 1 };
}

// Quét cả kỳ gốc để phản ánh điều chỉnh muộn. Giữ cảnh báo đã xử lý và khóa duy nhất qua các lần chạy.
export async function refreshAlerts(db: D1Database, app: string | null = null) {
  await db.batch([
    db.prepare("update report_alerts set active=0 where active=1 and (?1 is null or appId=?1)").bind(app),
    db
      .prepare(
        `with ${agentSpend}, parts as (
select r.appId,r.id ruleId,r.limitMicros,
strftime(case r.cycle when 'day' then '%Y-%m-%d' else '%Y-%m' end,j.createdAt/1000,'unixepoch') period,
sum(coalesce(c.actualMicros,0)) confirmed,
sum(case when c.actualMicros is null and c.closedAt is not null then coalesce(c.estimatedMicros,0) else 0 end) estimated,
sum(case when c.actualMicros is null and c.closedAt is null then coalesce(c.budgetMicros,0) else 0 end) pending,
sum(c.id is null or (c.actualMicros is null and c.closedAt is not null and c.estimatedMicros is null)) missing
from report_rules r join credit_accounts a on r.appId=a.appId join ai_jobs j on j.accountId=a.id and j.snapshot is not null and json_extract(j.snapshot,'$.agent') is null
left join provider_calls c on c.appId=r.appId and c.jobId=j.id
where r.enabled=1 and (?1 is null or r.appId=?1) and (r.scope='app' or r.target=case r.scope when 'userId' then a.userId when 'model' then coalesce(c.model,json_extract(j.snapshot,'$.model')) when 'provider' then coalesce(c.provider,j.provider) when 'providerAccountId' then coalesce(c.providerAccountId,json_extract(j.snapshot,'$.providerAccountId')) end)
group by r.id,period
union all select r.appId,r.id,r.limitMicros,strftime(case r.cycle when 'day' then '%Y-%m-%d' else '%Y-%m' end,c.startedAt/1000,'unixepoch') period,
sum(case when not c.estimated then c.costMicros else 0 end),sum(case when c.estimated then c.costMicros else 0 end),sum(c.pending),0
from report_rules r join agentSpend c on r.appId=c.appId where r.enabled=1 and (?1 is null or r.appId=?1)
and (r.scope='app' or r.target=case r.scope when 'userId' then c.userId when 'model' then c.model when 'provider' then c.provider when 'providerAccountId' then c.providerAccountId end)
group by r.id,period),
spend as (select appId,ruleId,limitMicros,period,sum(confirmed) confirmed,sum(estimated) estimated,sum(pending) pending,sum(missing) missing from parts group by ruleId,period)
insert into report_alerts(id,appId,ruleId,period,reason,limitMicros,confirmed,estimated,pending,missing,active,createdAt)
select lower(hex(randomblob(16))),appId,ruleId,period,reason,limitMicros,confirmed,estimated,pending,missing,1,?2 from spend cross join (select 'missing' reason union all select 'limit')
where (reason='missing' and missing>0) or (reason='limit' and confirmed+estimated+pending>=limitMicros)
on conflict(appId,ruleId,period,reason,limitMicros) do update set confirmed=excluded.confirmed,estimated=excluded.estimated,pending=excluded.pending,missing=excluded.missing,active=1`,
      )
      .bind(app, Date.now()),
  ]);
}

// Một lượt có thể qua nửa đêm. Cả cảnh báo và báo cáo lấy ngày của lần gọi.
export const agentSpend = `agentSpend as (
select a.appId,a.userId,j.id jobId,json_extract(j.snapshot,'$.model') model,j.provider,
json_extract(j.snapshot,'$.providerAccountId') providerAccountId,c.startedAt,c.status,c.billed,c.estimated,c.costMicros,
case when c.status='running' then c.reservedMicros else 0 end pending
from agent_calls c join ai_jobs j on j.id=c.jobId join credit_accounts a on a.id=j.accountId
union all
select appId,null,null,model,provider,providerAccountId,createdAt,'test',0,
exists(select 1 from json_each(checks) where json_extract(value,'$.estimated')),costMicros,
case when finishedAt is null and createdAt>unixepoch()*1000-${TEST_MS} then max(0,reservedMicros-costMicros) else 0 end from agent_tests)`;

// So sánh độc lập với sổ và lô, kể cả khi cùng một ví đang giữ cả media và Emotion.
export const agentBooks = `with wallets as (select id from credit_accounts a where appId=?1 and (?2 is null or userId=?2)
 and exists(select 1 from ai_jobs j join agent_turns t on t.jobId=j.id where j.accountId=a.id)),
ledger as (select jobId,sum(amount) amount from credit_entries where accountId in (select id from wallets) and kind in ('hold','settle','adjustment') group by jobId)
select (select count(*) from wallets a where
 (select coalesce(sum(held),0) from credit_lots where accountId=a.id)<>(select coalesce(sum(heldCredits),0) from ai_jobs where accountId=a.id and chargedCredits is null))
 + count(*) issues from agent_turns t join ai_jobs j on t.jobId=j.id left join ledger e on e.jobId=j.id where j.accountId in (select id from wallets) and
 (e.amount is null or -e.amount<>coalesce(j.chargedCredits-j.adjustedCredits,j.heldCredits) or t.costMicros<>(select coalesce(sum(costMicros),0) from agent_calls where jobId=j.id))`;
