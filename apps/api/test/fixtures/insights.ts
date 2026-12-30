// Chạy sau reportFixture trên D1 local để thử lọc qua 200 tài khoản và đối chiếu lô hỗn hợp.
export function insightFixture() {
  const app = "70700000-0000-4000-8000-000000000008";
  const sale = "11111111-1111-4111-a111-111111111111";
  const jan = Date.UTC(2026, 0, 17),
    feb = Date.UTC(2026, 1, 1);
  const seq = "with recursive seq(i) as (select 1 union all select i+1 from seq where i<205)";
  return [
    `${seq} insert into user(id,name,email,emailVerified,createdAt,updatedAt) select 'person-'||i,'Khách','studio'||i||'@localhost.test',1,1,1 from seq`,
    `${seq} insert into credit_accounts(id,appId,userId,createdAt,updatedAt) select 'acct-'||i,'${app}','person-'||i,1,1 from seq`,
    `${seq} insert into ai_jobs(id,accountId,requestKey,request,snapshot,provider,status,creditsPer1000,heldCredits,chargedCredits,createdAt)
 select 'activity-'||i,'acct-'||i,'r','{"capability":"image.generate.v1"}',
 json_object('plan',case when i%3=0 then 'trial' else 'free' end,'model','image-1','providerAccountId','images'),
 'images','succeeded',0,100,100,${jan}+i*3600000 from seq`,
    `${seq} insert into provider_calls(id,jobId,appId,provider,providerAccountId,model,format,unit,units,epoch,budgetMicros,actualMicros,createdAt,submittedAt,closedAt)
 select 'img-'||i,'activity-'||i,'${app}','images','images','image-1','image','image',1,1,1500000,case when i=1 then 300000 when i=2 then 1420000 else i*1000 end,${jan},${jan},${jan} from seq`,
    `${seq} insert into credit_lots(id,accountId,sourceKey,source,startsAt,amount,remaining,spent,createdAt) select 'lot-'||i,'acct-'||i,'grant:'||i,case when i%3=0 then 'trial' else 'manual' end,1,100,case when i=1 then 40 else 0 end,case when i=1 then 60 else 100 end,1 from seq`,
    `${seq} insert into job_allocations(jobId,lotId,ordinal,held,charged) select 'activity-'||i,'lot-'||i,0,case when i=1 then 60 else 100 end,case when i=1 then 60 else 100 end from seq`,
    `insert into manual_grants(requestKey,appId,userId,recipientId,receivedAt,email,credits,payment,referenceKey,note,actor,createdAt)
 values('${sale}','${app}','person-1','person-1',${jan},'studio1@localhost.test',1000,'{"channel":"Đại lý","currency":"VND","reference":"VN-1","amountMinor":250000}','vn-1','','operator',${jan})`,
    `insert into manual_sale_finance(requestKey,appId,vndPerUsd,feeMinor,revision,actor,updatedAt) values('${sale}','${app}',25000,5000,1,'operator',${jan})`,
    `insert into credit_lots(id,accountId,sourceKey,source,startsAt,amount,remaining,spent,createdAt) values('sold','acct-1','manual:${sale}','manual',1,1000,960,40,1)`,
    "insert into job_allocations(jobId,lotId,ordinal,held,charged) values('activity-1','sold',1,40,40)",
    "update credit_accounts set balance=1000 where id='acct-1'",
    `insert into ai_jobs(id,accountId,requestKey,request,snapshot,provider,status,creditsPer1000,heldCredits,chargedCredits,createdAt)
 values('turn','acct-3','turn','{"capability":"agent.chat.v1"}','{"plan":"pro","model":"language-1","providerAccountId":"chat","agent":{"id":"x"}}','llm','failed',0,500,0,${feb - 15000})`,
    `${seq} insert into agent_calls(jobId,key,ordinal,status,billed,estimated,inputTokens,cachedTokens,outputTokens,costMicros,reservedMicros,startedAt)
 select 'turn','step-'||i,i,'failed',0,i=5,100,50,10,20000,20000,${feb - 4500}+i*1000 from seq where i<=5`,
    `insert into trial_spend(id,appId,provider,providerAccountId,kind,model,status,actualMicros,createdAt) values('probe','${app}','images','images','image.generate.v1','image-1','passed',35000,${jan})`,
  ];
}
