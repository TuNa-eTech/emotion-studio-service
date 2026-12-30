import {
  ManualSalesList,
  ManualSalesPreview,
  type ManualSalesQuery,
  type ManualSalesImport,
  type ManualSalesApply,
} from "@app-hub/contracts";
import { AppError, isUniqueViolation } from "../../lib/errors.ts";
import { stale } from "../ledger.ts";

const sale = `g.requestKey,g.createdAt,g.receivedAt,g.email,g.payment->>'$.reference' reference,
  g.payment->>'$.channel' channel,g.payment->>'$.currency' currency,g.payment->>'$.amountMinor' amountMinor,
  f.vndPerUsd,f.feeMinor,coalesce(f.revision,0) revision,f.updatedAt,f.actor,h.reason`;
const finance = `left join manual_sale_finance f on f.requestKey=g.requestKey and f.appId=g.appId
  left join manual_sale_finance_changes h on h.requestKey=f.requestKey and h.appId=f.appId and h.revision=f.revision`;
const eligible = `g.appId=?1 and g.payment is not null and g.cancelledAt is null`;

export async function listManualSales(db: D1Database, app: string, q: ManualSalesQuery) {
  const { results } = await db
    .prepare(
      `select ${sale} from manual_grants g ${finance}
    where ${eligible} and (?2 is null or g.referenceKey=?2 or g.email=?2)
    and (?3=0 or f.feeMinor is null or (g.payment->>'$.currency'='VND' and f.vndPerUsd is null))
    and (?4 is null or g.rowid < (select rowid from manual_grants where appId=?1 and requestKey=?4))
    order by g.rowid desc limit 51`,
    )
    .bind(app, q.search?.toLowerCase() || null, Number(q.missing ?? true), q.before ?? null)
    .all<ManualSalesList["items"][number]>();
  return ManualSalesList.parse({
    items: results.slice(0, 50),
    next: results.length > 50 ? results[49]!.requestKey : null,
  });
}

const selected = `from json_each(?2) i join manual_grants g on g.requestKey=i.value->>'$.requestKey'
  ${finance} where ${eligible} and coalesce(f.revision,0)=i.value->>'$.revision'`;
const conflict = () => new AppError("conflict", "Đơn đã thay đổi hoặc không còn đối soát được. Hãy tải lại danh sách.");

export async function previewManualSales(db: D1Database, app: string, { lines, reason }: ManualSalesImport) {
  const { results: rows } = await db
    .prepare(
      `select ${sale},
    i.value->>'$.vndPerUsd' nextRate,i.value->>'$.feeMinor' nextFee ${selected} order by i.key`,
    )
    .bind(app, JSON.stringify(lines))
    .all<ManualSalesPreview["rows"][number]>();
  if (rows.length !== lines.length) throw conflict();
  for (const r of rows) {
    if ((r.currency === "VND") !== (r.nextRate !== null))
      throw new AppError("bad_request", "Chỉ nhập tỷ giá cho đơn VND. Kiểm tra đơn " + r.reference + ".");
    if (r.vndPerUsd === r.nextRate && r.feeMinor === r.nextFee)
      throw new AppError("bad_request", "Bỏ đơn không thay đổi khỏi danh sách. Kiểm tra đơn " + r.reference + ".");
  }
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([app, reason, rows])));
  return ManualSalesPreview.parse({ rows, revision: new Uint8Array(hash).toHex() });
}

/** Kiểm tra lại cả phiên bản và trạng thái nhận trong giao dịch ghi. Không đụng tới ví hay biên nhận gốc. */
export async function applyManualSales(db: D1Database, app: string, actor: string, input: ManualSalesApply) {
  const { rows, revision } = await previewManualSales(db, app, input);
  if (revision !== input.revision) throw conflict();
  const changes = JSON.stringify(
    rows.map(({ requestKey, revision, receivedAt, nextRate, nextFee }) => ({
      requestKey,
      revision,
      receivedAt,
      nextRate,
      nextFee,
    })),
  );
  const now = Date.now();
  const guard = db.prepare("insert into batch_guards(stale) select 1 where changes()<>?").bind(rows.length);
  try {
    await db.batch([
      db
        .prepare(
          `insert into manual_sale_finance_changes
        (appId,requestKey,revision,updatedAt,actor,reason,previousRate,previousFee,vndPerUsd,feeMinor)
        select g.appId,g.requestKey,coalesce(f.revision,0)+1,?3,?4,?5,f.vndPerUsd,f.feeMinor,
        i.value->>'$.nextRate',i.value->>'$.nextFee' ${selected} and g.receivedAt is (i.value->>'$.receivedAt')`,
        )
        .bind(app, changes, now, actor, input.reason),
      guard,
      db
        .prepare(
          `insert into manual_sale_finance (appId,requestKey,revision,updatedAt,actor,vndPerUsd,feeMinor)
        select ?1,i.value->>'$.requestKey',(i.value->>'$.revision')+1,?3,?4,
        i.value->>'$.nextRate',i.value->>'$.nextFee' from json_each(?2) i where true
        on conflict(requestKey) do update set revision=excluded.revision,updatedAt=excluded.updatedAt,
        actor=excluded.actor,vndPerUsd=excluded.vndPerUsd,feeMinor=excluded.feeMinor
        where manual_sale_finance.appId=excluded.appId and manual_sale_finance.revision=excluded.revision-1`,
        )
        .bind(app, changes, now, actor),
      guard,
    ]);
  } catch (error) {
    if (stale(error) || isUniqueViolation(error)) throw conflict();
    throw error;
  }
  return { count: rows.length };
}
