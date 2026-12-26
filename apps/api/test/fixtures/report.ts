// Bộ số độc lập cho Worker và CMS local. Chỉ chạy trên D1 thử nghiệm.
export function reportFixture(environment: string, org: string) {
  if (!/^[a-zA-Z0-9_-]*$/.test(org) || environment !== "sandbox") throw Error("Chỉ dùng dữ liệu thử");
  const jan = Date.UTC(2026, 0, 5),
    feb = Date.UTC(2026, 1, 5);
  const sql = [
    "insert into apps values ('70700000-0000-4000-8000-000000000008','p8-report','P8','',1,1)",
    "insert into user(id,name,email,createdAt,updatedAt) values('u8','Thử','p8@localhost.test',1,1)",
    "insert into credit_accounts(id,appId,userId,createdAt,updatedAt) values('wallet8','70700000-0000-4000-8000-000000000008','u8',1,1)",
  ];
  for (const id of ["jan", "feb", "extra"]) {
    const extra = id === "extra",
      at = id === "feb" ? feb : jan,
      amount = extra ? 1000000 : 2800000,
      price = extra ? 500 : 999,
      kind = extra ? "topup" : "pro";
    sql.push(
      `insert into billing_orders(id,environment,organizationId,polarOrderId,polarModifiedAt,appId,userId,kind,polarCustomerId,billingReason,status,paid,currency,subtotalCents,discountCents,netCents,taxCents,totalCents,refundedCents,refundedTaxCents,feeCents,credits,fulfillment,grantedAt,polarCreatedAt,paidAt,createdAt,updatedAt)
values('${id}','sandbox','${org}','${id}','v1','70700000-0000-4000-8000-000000000008','u8','${kind}','test','${id === "feb" ? "subscription_cycle" : "subscription_create"}','paid',1,'usd',${price},0,${price},0,${price},0,0,${extra ? 83 : 115},${amount},'granted',${at},${at},${at},${at},${at})`,
      `insert into credit_lots(id,accountId,sourceKey,source,subscriptionKey,startsAt,expiresAt,amount,remaining,spent,valueCents,createdAt) values('${id}','wallet8','polar:sandbox:${org}:order:${id}','${kind}','sub',${at + Number(extra)},${at + 2500000000},${amount},0,${amount},${price},${at})`,
    );
  }
  const series = "with recursive seq(i) as (select 1 union all select i+1 from seq where i<238)";
  sql.push(
    `${series} insert into ai_jobs(id,accountId,requestKey,request,snapshot,provider,status,creditsPer1000,heldCredits,chargedCredits,createdAt,finishedAt)
select 'job-'||i,'wallet8','req-'||i,'{"capability":"video.generate.v1"}','{"quality":"HD","model":"clip","providerAccountId":"acc"}','mock','succeeded',1,200000,case when i<=33 then 200000 else 0 end,case when i<=15 then ${jan} else ${feb} end+i,${feb}+i from seq`,
    `${series} insert into provider_calls(id,jobId,appId,provider,providerAccountId,model,externalId,format,unit,units,epoch,budgetMicros,estimatedMicros,actualMicros,createdAt,submittedAt,closedAt)
select 'call-'||i,'job-'||i,'70700000-0000-4000-8000-000000000008','mock','acc',case when i<=33 then 'clip' else '=test' end,'ext-'||i,'video','second',5,1,400000,340000,case when i>33 then 0 end,${jan}+i,${jan}+i,${feb}+i from seq`,
    `${series} insert into job_allocations(jobId,lotId,ordinal,held,charged) select 'job-'||i,case when i<=14 then 'jan' when i=15 or i>=30 then 'extra' else 'feb' end,0,200000,200000 from seq where i<=33`,
    "update job_allocations set charged=100000,held=100000 where jobId in ('job-14','job-15')",
    "insert into job_allocations(jobId,lotId,ordinal,held,charged) values('job-14','extra',1,100000,100000),('job-15','jan',1,100000,100000)",
    `insert into denied_intents(id,accountId,requestKey,capability,code,createdAt) values('denial','wallet8','one','video.generate.v1','insufficient_credit',${jan})`,
  );
  return sql;
}

// Tách khỏi 238 tác vụ mẫu để kiểm tra liên kết từ CMS với UUID đúng hợp đồng.
export const reviewTraceFixture = [
  "insert into apps values ('70700000-0000-4000-8000-000000000009','review-trace','Đối soát','',1,1)",
  "insert into credit_accounts(id,appId,userId,createdAt,updatedAt) values('trace-wallet','70700000-0000-4000-8000-000000000009','u8',1,1)",
  `insert into ai_jobs(id,accountId,requestKey,request,snapshot,provider,status,creditsPer1000,heldCredits,chargedCredits,createdAt,finishedAt)
   values('70700000-0000-4000-8000-000000000010','trace-wallet','trace-job','{"capability":"video.generate.v1"}',
   '{"quality":"HD","model":"clip","providerAccountId":"70700000-0000-4000-8000-000000000011","version":"70700000-0000-4000-8000-000000000012","refundPercent":100}',
   'simulated','failed',1,100,0,1767600000000,1767600001000)`,
];
