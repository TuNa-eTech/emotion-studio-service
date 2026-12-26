// Dữ liệu tổng hợp bổ sung trên reportFixture. Không gọi Polar hoặc dịch vụ AI.
export function kpiFixture() {
  const start = Date.UTC(2026, 0, 1),
    paid = Date.UTC(2026, 0, 5),
    due = Date.UTC(2026, 0, 31),
    late = Date.UTC(2026, 1, 1);
  const rows = [
    `insert into billing_offers(id,appId,environment,version,organizationId,"values",updatedBy,reason,createdAt,updatedAt)
 select 'offer',appId,environment,1,organizationId,'{}','test','test',1,1 from billing_orders where id='jan'`,
    `update billing_orders set polarSubscriptionId='sub8',grantedAt=paidAt,fulfillment='granted' where id='jan'`,
    `update billing_orders set polarSubscriptionId='sub8',paidAt=${late},grantedAt=${late},fulfillment='granted' where id='feb'`,
    `update billing_orders set paidAt=${paid + 30},grantedAt=${paid + 30},billingReason='purchase',fulfillment='granted' where id='extra'`,
    `insert into billing_periods(id,environment,polarSubscriptionId,orderId,startsAt,endsAt,createdAt) values
 ('first','sandbox','sub8','jan',${paid},${due},${paid}),('next','sandbox','sub8','feb',${due},${Date.UTC(2026, 2, 1)},${late})`,
    `insert into denied_intents(id,accountId,requestKey,capability,code,createdAt) values('again','wallet8','two','video.generate.v1','insufficient_credit',${paid + 12})`,
    `update ai_jobs set snapshot=json_set(snapshot,'$.plan','pro'),provider='runway',finishedAt=createdAt+100 where id in ('job-1','job-2','job-3','job-4','job-5')`,
    `update provider_calls set provider='runway' where jobId in ('job-1','job-2','job-3','job-4','job-5')`,
    "update ai_jobs set finishedAt=createdAt+900 where id='job-2'",
    "update ai_jobs set status='failed',chargedCredits=0 where id='job-3'",
    "update job_allocations set charged=0 where jobId='job-3'",
    "update ai_jobs set status='needs_review',chargedCredits=null,finishedAt=null where id='job-4'",
    "update job_allocations set charged=null where jobId='job-4'",
    "update ai_jobs set heldCredits=240000,finishedAt=createdAt+500 where id='job-5'",
    `insert into credit_entries(id,accountId,key,kind,amount,jobId,createdAt) values('adj','wallet8','adjust:test','adjustment',10000,'job-2',${late})`,
  ];
  for (const k of [8, 9, 10, 11]) {
    const id = "u" + k;
    if (k !== 8)
      rows.push(
        `insert into user(id,name,email,createdAt,updatedAt) values('${id}','Test','${id}@localhost.test',1,1)`,
      );
    rows.push(`insert into billing_checkouts(id,appId,environment,organizationId,userId,requestKey,kind,offerId,productId,unitPriceCents,unitCredits,status,polarCheckoutId,createdAt,updatedAt)
 select 'checkout${k}',appId,environment,organizationId,'${id}','req','pro','offer','pro',999,2800000,'closed','external${k}',${k === 11 ? start - 1 : start},${start} from billing_orders where id='jan'`);
    if (k !== 8)
      rows.push(
        `insert into billing_orders(id,environment,organizationId,polarOrderId,polarModifiedAt,appId,userId,kind,polarCustomerId,billingReason,status,paid,currency,subtotalCents,discountCents,netCents,taxCents,totalCents,refundedCents,refundedTaxCents,polarCreatedAt,paidAt,createdAt,updatedAt,grantedAt,polarSubscriptionId,fulfillment)
 select 'order${k}',environment,organizationId,'order${k}','v1',appId,'${id}','pro','test','subscription_create','paid',1,'usd',999,0,999,0,999,0,0,paidAt,paidAt,paidAt,paidAt,paidAt,'sub${k}','granted' from billing_orders where id='jan'`,
        `insert into billing_periods(id,environment,polarSubscriptionId,orderId,startsAt,endsAt,createdAt) values('period${k}','sandbox','sub${k}','order${k}',${paid},${due},${paid})`,
        `insert into billing_subscriptions(id,environment,organizationId,polarSubscriptionId,polarModifiedAt,polarCustomerId,appId,userId,checkoutId,offerId,status,cancelAtPeriodEnd,periodStart,periodEnd,createdAt,updatedAt)
 select 's${k}',environment,organizationId,'sub${k}','v1','test',appId,'${id}','checkout${k}','offer','${k === 9 ? "canceled" : k === 10 ? "past_due" : "active"}',${Number(k === 9)},${paid},${due},${paid},${due} from billing_orders where id='jan'`,
      );
  }
  rows.push(`insert into billing_checkouts(id,appId,environment,organizationId,userId,requestKey,kind,offerId,productId,unitPriceCents,unitCredits,status,polarCheckoutId,createdAt,updatedAt)
 select 'repeat',appId,environment,organizationId,userId,'req2','pro','offer','pro',999,2800000,'expired','external2',${start + 1},${start + 1} from billing_orders where id='jan'`);
  return rows;
}
