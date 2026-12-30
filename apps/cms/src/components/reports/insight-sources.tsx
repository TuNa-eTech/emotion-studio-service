import type { InsightFilter, InsightOverview } from "@app-hub/contracts";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { formatNumber as num, formatRate } from "@/lib/format";
import { Summary, Figures, display, funding, kinds, plans, signed } from "./insight-summary";
import { usd } from "./tools";

type Props = { app: string; filter: InsightFilter; data: InsightOverview };
function Mix({ app, filter, data }: { app: string; filter: InsightFilter; data: InsightOverview }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {(["plans", "channels"] as const).map((dim) => {
        const byPlan = dim === "plans";
        const rows = data[dim];
        const field = byPlan ? "cost" : "gross";
        const total = rows.reduce((n, row) => n + row.totals[field], 0);
        return (
          <section className="panel space-y-4 p-4 sm:p-5" key={dim}>
            <h3 className="section-title">{byPlan ? "Giá vốn theo gói" : "Tiền thu theo kênh"}</h3>
            {!rows.length && <p>Chưa phát sinh trong kỳ.</p>}
            {rows.map(({ key, users, totals: t }) => {
              const share = total ? t[field] / total : 0;
              return (
                <div key={key} className="space-y-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span>
                      <Link
                        className="insight-link"
                        to="/apps/$app/reports"
                        params={{ app }}
                        search={{ tab: "users", insight: { ...filter, [byPlan ? "plan" : "channel"]: key } }}
                      >
                        {byPlan ? display(plans, key) : key}
                      </Link>
                      <small className="ml-2 text-muted-foreground">{num(users)} người</small>
                    </span>
                    <span className="font-medium">
                      {usd(t[field])} {total > 0 && <small>({formatRate(share)})</small>}
                    </span>
                  </div>
                  <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className={"h-full rounded-full " + (byPlan ? "insight-ink-1" : "insight-ink-0")}
                      style={{ width: 100 * share + "%" }}
                    />
                  </div>
                </div>
              );
            })}
            <p className="text-xs leading-relaxed text-muted-foreground">
              {byPlan
                ? "Tính trên giá vốn người dùng đã biết. Một người có thể dùng nhiều gói trong kỳ."
                : "Tính trên tiền thu đã quy đổi sang USD, trước khi trừ hoàn tiền và phí."}
            </p>
          </section>
        );
      })}
    </div>
  );
}
export function Overview({ app, filter, data }: Props) {
  const { internal, unattributed } = data;
  return (
    <>
      {!data.daily.length && <p role="status">Chưa phát sinh giao dịch hoặc hoạt động trong kỳ này.</p>}
      <Summary totals={data.totals} coverage={data} cash daily={data.daily}>
        <Mix app={app} filter={filter} data={data} />
      </Summary>
      <section className="panel space-y-4 p-4 sm:p-5">
        <h3 className="section-title">Khoản không gán cho người dùng</h3>
        <Figures
          values={{
            "Chi phí nội bộ": usd(internal.cost),
            "Dự phòng nội bộ": usd(internal.pending),
            "Đơn chưa xác định chủ": num(unattributed.orders),
            "Thu ròng chưa xác định chủ": usd(unattributed.net),
          }}
        />
        <p className="text-muted-foreground">
          Các khoản này đã nằm trong tổng quan. Bảng người dùng chỉ tính các khoản đã gán được cho từng tài khoản.
        </p>
      </section>
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/apps/$app/reports" params={{ app }} search={{ tab: "users", insight: filter }}>
            So sánh người dùng
            <ArrowRight />
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/apps/$app/reports" params={{ app }} search={{ tab: "sources", insight: filter }}>
            Xem nguồn thu và chi phí
            <ArrowRight />
          </Link>
        </Button>
      </div>
      <p className="text-muted-foreground">
        Tiền thu tính theo đơn ghi nhận trong kỳ. Lãi đóng góp bằng doanh thu phân bổ theo credit đã tiêu trừ phí phân
        bổ và giá vốn AI, chưa trừ chi phí vận hành chung.
      </p>
    </>
  );
}
const dimensions = {
  plans: "Gói khi dùng",
  funding: "Nguồn credit",
  providers: "Dịch vụ",
  accounts: "Tài khoản dịch vụ",
  models: "Model",
  kinds: "Loại tác vụ",
};
type Dimension = keyof typeof dimensions;
function groupInfo(dim: Dimension, key: string) {
  switch (dim) {
    case "plans":
      return { name: display(plans, key), field: "plan" };
    case "funding":
      return { name: display(funding, key), field: "funding" };
    case "providers":
      return { name: key, field: "provider" };
    case "models":
      return { name: key, field: "model" };
    case "kinds":
      return { name: display(kinds, key), field: "kind" };
    case "accounts":
      return { name: key, field: "providerAccountId" };
  }
}
function SourceTable({ headers, rows }: { headers: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  if (!rows.length) return <p>Chưa phát sinh trong kỳ.</p>;
  return (
    <table className="insight-table">
      <thead>
        <tr>
          {headers.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, cells }) => (
          <tr key={key}>
            {cells.map((v, i) => (
              <td key={headers[i]} data-label={headers[i]}>
                {v}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
export function Sources({ app, filter, data }: Props) {
  const [dimension, setDimension] = useState<Dimension>("plans");
  const groups = data[dimension];
  const max = groups.reduce((peak, g) => Math.max(peak, g.totals.cost), 1);
  const period = { from: filter.from, to: filter.to };
  return (
    <>
      <section className="panel space-y-4 p-4 sm:p-5">
        <h3 className="section-title">Tiền thu theo kênh</h3>
        <SourceTable
          headers={["Kênh thu", "Người mua", "Đơn", "Tiền gốc", "Hoàn", "Phí", "Thu ròng"]}
          rows={data.channels.map(({ key, users, vnd, usdCents, totals: t }) => ({
            key,
            cells: [
              <Link
                key={key}
                className="insight-link"
                to="/apps/$app/reports"
                params={{ app }}
                search={{ tab: "users", insight: { ...period, channel: key } }}
              >
                {key}
              </Link>,
              num(users),
              num(t.orders),
              <>
                {vnd > 0 && <span className="block">{num(vnd)} ₫</span>}
                {(usdCents > 0 || !vnd) && usd(usdCents * 10000)}
              </>,
              usd(t.refund),
              <>
                {usd(t.cashFee)}
                {t.incompleteOrders > 0 && <small className="block">Chưa đủ</small>}
                {t.estimatedOrders > 0 && <small className="block">Ước tính</small>}
              </>,
              <>
                {signed(t.net)}
                {t.incompleteOrders > 0 && <small className="block">Thiếu dữ liệu {num(t.incompleteOrders)} đơn</small>}
              </>,
            ],
          }))}
        />
        <p className="text-muted-foreground">
          Số tiền gốc giữ nguyên đơn vị. Các cột hoàn, phí và thu ròng dùng USD theo tỷ giá của từng đơn. Chọn kênh để
          xem người mua đã xác định.
        </p>
      </section>
      <section className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="section-title">Phân tích giá vốn và lãi</h3>
          <NativeSelect
            aria-label="Nhóm chi phí theo"
            value={dimension}
            onChange={(e) => setDimension(e.target.value as Dimension)}
          >
            {Object.entries(dimensions).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <SourceTable
          headers={[
            dimensions[dimension],
            "Người dùng",
            "Yêu cầu",
            "Lần gọi",
            "Doanh thu",
            "Phí",
            "Giá vốn",
            "Lãi đóng góp",
          ]}
          rows={groups.map(({ key, users, totals: t }) => {
            const { name, field } = groupInfo(dimension, key);
            return {
              key,
              cells: [
                <div key={key} className="space-y-2">
                  <Link
                    className="insight-link"
                    to="/apps/$app/reports"
                    params={{ app }}
                    search={{ tab: "users", insight: { ...period, [field]: key } }}
                  >
                    {name}
                  </Link>
                  <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary" style={{ width: (100 * t.cost) / max + "%" }} />
                  </div>
                </div>,
                num(users),
                num(t.requests),
                num(t.calls),
                <>
                  {usd(t.revenue)}
                  {t.unknownRevenue > 0 && <small className="block">Chưa đủ</small>}
                </>,
                <>
                  {usd(t.fee)}
                  {t.unknownFees > 0 && <small className="block">Chưa đủ</small>}
                </>,
                <>
                  {usd(t.cost)}
                  {t.missing > 0 && <small className="block">Thiếu {num(t.missing)} lượt</small>}
                </>,
                <>
                  {signed(t.profit)}
                  {t.profit !== null && (t.estimated > 0 || t.estimatedFees > 0) && (
                    <small className="block">Tạm tính</small>
                  )}
                </>,
              ],
            };
          })}
        />
        <p className="text-muted-foreground">
          Thanh ngang so sánh giá vốn đã biết. Dấu — là chưa đủ dữ liệu để tính lãi.{" "}
          {dimension !== "funding" && dimension !== "plans" && "Các nhóm này gồm cả chi phí chạy thử nội bộ. "}{" "}
          {dimension === "funding"
            ? "Giá vốn chia theo tỷ trọng credit. Một yêu cầu có thể dùng nhiều nguồn, không cộng số người và số lượt giữa các dòng."
            : "Doanh thu và phí được phân bổ theo credit đã dùng."}
        </p>
      </section>
    </>
  );
}
