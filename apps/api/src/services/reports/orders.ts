import { DEFAULT_OFFER } from "../billing/offers.ts";

// Hoàn liên quan đến tranh chấp đã mất chỉ trừ phần lớn hơn, giống sổ thanh toán.
// Chỉ gán người mua sau khi đã kiểm tra chủ đơn, kể cả đơn hoàn hết trước lúc cấp.
export const paidOrders = (includeUnassigned: boolean) => `sales as (
 select o.*, o.userId is not null and o.fulfillment in ('granted','not_granted') and o.id not in (
 select i.orderId from billing_issues i where i.orderId is not null and i.kind='identity_conflict' and i.status='open'
 ) attributed, o.provider||':'||o.environment||':'||o.organizationId||':order:'||o.polarOrderId sourceKey,
 coalesce(o.feeCents,case when o.totalCents=0 then 0 else
 (o.totalCents*coalesce(k.feeEstimateBps,json_extract(f."values",'$.feeEstimateBps'),${DEFAULT_OFFER.feeEstimateBps})+9999)/10000+coalesce(k.feeEstimateFixedCents,json_extract(f."values",'$.feeEstimateFixedCents'),${DEFAULT_OFFER.feeEstimateFixedCents}) end) baseFee
 from billing_orders o left join billing_offers f on f.id=o.offerId and f.appId=o.appId
 left join billing_offer_products k on k.offerId=o.offerId and k.provider=o.provider
 where o.appId=?1 and (?2 is null or o.userId=?2) and o.environment=?6 and (o.provider<>'polar' or o.organizationId=?7) ${includeUnassigned ? "" : "and o.userId is not null"} and o.paid=1 and o.kind is not null and lower(o.currency)='usd'
), lost as (select d.* from billing_adjustments d join sales s on s.id=d.orderId where d.kind='dispute' and d.status in ('lost','prevented')),
refunds as (select r.orderId,d.polarId,sum(r.amountCents) amount,sum(coalesce(r.feeCents,0)) fee from billing_adjustments r join sales s on s.id=r.orderId
 left join lost d on d.orderId=r.orderId and d.polarId=r.polarDisputeId where r.kind='refund' and r.status='succeeded' group by r.orderId,d.polarId),
adjustments as (select orderId,sum(amount) returned,case when count(*)=count(fee) then sum(fee) end disputeFee from (
select orderId,amount,fee from refunds where polarId is null union all
select d.orderId,max(d.amountCents,coalesce(r.amount,0)),d.feeCents from lost d left join refunds r on d.orderId=r.orderId and d.polarId=r.polarId
) group by orderId),
priced as (select s.*,min(s.netCents,max(s.refundedCents,coalesce(d.returned,0))) refunded,
s.baseFee+case when d.orderId is null then 0 else d.disputeFee end fee from sales s left join adjustments d on s.id=d.orderId)`;

export const orders = paidOrders(false);
