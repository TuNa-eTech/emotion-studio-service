import type { FinancialReport, ReportFilter } from "@app-hub/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { usd } from "./tools";

const labels = { model: "Model", provider: "Dịch vụ", userId: "Người dùng" };
type Dimension = keyof typeof labels;
type Totals = FinancialReport["totals"];
const count = (n: number) => n.toLocaleString("vi-VN");

export function Activity({ totals: t }: { totals: Totals }) {
  return (
    <p className="leading-6">
      {count(t.count)} tác vụ, {count(t.succeeded)} thành công, {count(t.failed)} lỗi, {count(t.underReview)} chờ kiểm
      tra, {count(t.count - t.succeeded - t.failed - t.underReview)} đang xử lý. <br />
      Credit thực thu {count(t.credits)}, đang giữ {count(t.heldCredits)}, đã trả {count(t.returnedCredits)}.
    </p>
  );
}

export function Comparison({
  groups,
  filter,
  change,
}: {
  groups: FinancialReport["groups"];
  filter: ReportFilter;
  change: (filter: ReportFilter) => void;
}) {
  const [dimension, setDimension] = useState<Dimension>("model");
  const [limit, setLimit] = useState(8);
  const rows = groups[dimension];
  return (
    <section className="space-y-3 border-y py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">So sánh toàn kỳ</h2>
        <div role="group" aria-label="So sánh theo" className="flex flex-wrap gap-1">
          {(Object.keys(labels) as Dimension[]).map((d) => (
            <Button
              key={d}
              type="button"
              variant={dimension === d ? "secondary" : "ghost"}
              aria-pressed={dimension === d}
              onClick={() => {
                setDimension(d);
                setLimit(8);
              }}
            >
              {labels[d]}
            </Button>
          ))}
        </div>
      </div>
      <p className="text-muted-foreground">Chọn tên nhóm để lọc tác vụ. Vốn đã biết gồm cả ước tính.</p>
      <ul className="divide-y">
        {rows.slice(0, limit).map(({ key, totals: t }) => (
          <li
            key={key}
            className="grid grid-cols-2 items-start gap-2 py-3 sm:grid-cols-[minmax(0,1.5fr)_repeat(4,minmax(0,1fr))]"
          >
            <button
              className="col-span-2 min-h-10 cursor-pointer text-left font-medium underline underline-offset-4 hover:text-accent-foreground sm:col-span-1"
              onClick={() => change({ ...filter, [dimension]: key, page: 1 })}
            >
              {key}
            </button>
            <span>
              Tác vụ
              <br />
              <b className="font-semibold">{count(t.count)}</b>
            </span>
            <span>
              Credit thu
              <br />
              <b className="font-semibold">{count(t.credits)}</b>
            </span>
            <span>
              Vốn đã biết
              <br />
              <b className="font-semibold">{usd(t.confirmed + t.estimated)}</b>
              {t.missing > 0 && <small className="block">Thiếu {t.missing} lượt</small>}
              {t.running > 0 && <small className="block">Đang chạy {t.running} lượt</small>}
            </span>
            <span>
              Lãi {t.profit !== null && (t.provisional || t.estimatedFees) ? "tạm tính" : ""}
              <br />
              <b className="font-semibold">{usd(t.profit)}</b>
              {t.unknownRevenue > 0 && <small className="block">Thiếu giá trị lô</small>}
              {t.unknownFees > 0 && <small className="block">Thiếu phí</small>}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > limit && (
        <Button variant="outline" onClick={() => setLimit(limit + 20)}>
          Xem thêm nhóm ({rows.length - limit})
        </Button>
      )}
    </section>
  );
}
