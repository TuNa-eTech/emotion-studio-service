import {
  CostPreview,
  type CostImport,
  type ReportRule,
} from "@app-hub/contracts";
import { AppError } from "../../lib/errors.ts";

// Không suy ra chi phí từ hóa đơn gộp. Chỉ nhận mã tác vụ đã gửi và đã đóng.
const join = `from json_each(?1) i
join provider_calls c on c.appId=?2 and c.jobId=i.value->>'$.jobId'
and c.provider=i.value->>'$.provider' and c.providerAccountId=i.value->>'$.providerAccountId'
and c.externalId=i.value->>'$.externalId' and c.submittedAt is not null and c.closedAt is not null
join ai_jobs j on j.id=c.jobId and j.snapshot is not null
join credit_accounts a on a.id=j.accountId and a.appId=c.appId`;
export async function preview(
  db: D1Database,
  app: string,
  { lines, reason }: CostImport,
) {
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
      !call || !/^[A-Za-z0-9_-]{1,180}$/.test(line.externalId)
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
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([app, reason, rows])),
  );
  return CostPreview.parse({ rows, revision: new Uint8Array(hash).toHex() });
}
export async function applyCosts(
  db: D1Database,
  app: string,
  actor: string,
  input: CostImport & { revision: string },
) {
  const { rows, revision } = await preview(db, app, input);
  const changed = rows.filter((r) => r.state === "matched");
  if (rows.some((r) => r.state === "conflict" || r.state === "unmatched"))
    throw new AppError(
      "invalid_state",
      "Tách các dòng sai mã hoặc xung đột trước khi xác nhận",
    );
  if (!changed.length) return { count: 0 };
  if (input.revision !== revision)
    throw new AppError("conflict", "Chi phí thay đổi, hãy xem trước lại");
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
      db
        .prepare("insert into batch_guards(stale) select 1 where changes()<>?")
        .bind(changed.length),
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

export async function saveRule(
  db: D1Database,
  app: string,
  actor: string,
  r: ReportRule,
) {
  await db
    .prepare(
      `insert into report_rules (id,appId,scope,target,cycle,limitMicros,enabled,actor,createdAt)
values (?,?,?,?,?,?,?,?,?) on conflict(appId,cycle,scope,target) do update set limitMicros=excluded.limitMicros,enabled=excluded.enabled,actor=excluded.actor,createdAt=excluded.createdAt`,
    )
    .bind(
      crypto.randomUUID(),
      app,
      r.scope,
      r.target,
      r.cycle,
      r.limitMicros,
      Number(r.enabled),
      actor,
      Date.now(),
    )
    .run();
  await refreshAlerts(db, app);
  return { count: 1 };
}

// Quét cả kỳ gốc để phản ánh điều chỉnh muộn. Giữ cảnh báo đã xử lý và khóa duy nhất qua các lần chạy.
export async function refreshAlerts(db: D1Database, app: string | null = null) {
  await db.batch([
    db
      .prepare(
        "update report_alerts set active=0 where active=1 and (?1 is null or appId=?1)",
      )
      .bind(app),
    db
      .prepare(
        `with spend as (
select r.appId,r.id ruleId,r.limitMicros,
strftime(case r.cycle when 'day' then '%Y-%m-%d' else '%Y-%m' end,j.createdAt/1000,'unixepoch') period,
sum(coalesce(c.actualMicros,0)) confirmed,
sum(case when c.actualMicros is null and c.closedAt is not null then coalesce(c.estimatedMicros,0) else 0 end) estimated,
sum(case when c.actualMicros is null and c.closedAt is null then coalesce(c.budgetMicros,0) else 0 end) pending,
sum(c.id is null or (c.actualMicros is null and c.closedAt is not null and c.estimatedMicros is null)) missing
from report_rules r join credit_accounts a on r.appId=a.appId join ai_jobs j on j.accountId=a.id and j.snapshot is not null
left join provider_calls c on c.appId=r.appId and c.jobId=j.id
where r.enabled=1 and (?1 is null or r.appId=?1) and (r.scope='app' or r.target=case r.scope when 'userId' then a.userId when 'model' then coalesce(c.model,json_extract(j.snapshot,'$.model')) when 'provider' then coalesce(c.provider,j.provider) when 'providerAccountId' then coalesce(c.providerAccountId,json_extract(j.snapshot,'$.providerAccountId')) end)
group by r.id,period)
insert into report_alerts(id,appId,ruleId,period,reason,limitMicros,confirmed,estimated,pending,missing,active,createdAt)
select lower(hex(randomblob(16))),appId,ruleId,period,reason,limitMicros,confirmed,estimated,pending,missing,1,?2 from spend cross join (select 'missing' reason union all select 'limit')
where (reason='missing' and missing>0) or (reason='limit' and confirmed+estimated+pending>=limitMicros)
on conflict(appId,ruleId,period,reason,limitMicros) do update set confirmed=excluded.confirmed,estimated=excluded.estimated,pending=excluded.pending,missing=excluded.missing,active=1`,
      )
      .bind(app, Date.now()),
  ]);
}
