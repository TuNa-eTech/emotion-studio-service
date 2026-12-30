import type { InsightDetail, InsightFilter, InsightUsers } from "@app-hub/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { money } from "@/components/grants/values";
import { formatNumber as num } from "@/lib/format";
import { display, Figures, funding, kinds, plans, Reliability, signed, statuses, Summary } from "./insight-summary";
import { usd } from "./tools";

type Props = { app: string; filter: InsightFilter; cash: boolean };
const sortLabels = {
  profit: "Lãi đóng góp",
  cost: "Giá vốn",
  freeCost: "Giá vốn Free",
  subsidy: "Chi phí quà",
  revenue: "Doanh thu phân bổ",
  requests: "Yêu cầu",
  calls: "Lần gọi dịch vụ",
  net: "Thu ròng",
};
const count = (n: number | null) => (n === null ? "—" : num(n));
const at = (n: number) => new Date(n).toISOString().slice(0, 19).replace("T", " ");
const units = {
  image: "ảnh",
  second: "giây",
  request: "yêu cầu",
  character: "ký tự",
  input_ms: "ms nguồn",
  output_ms: "ms đầu ra",
  extension_ms: "ms nối thêm",
};
function Pages({ total, current, change }: { total: number; current: number; change: (n: number) => void }) {
  if (total <= 25 && current <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" size="sm" disabled={current === 1} onClick={() => change(current - 1)}>
        Trang trước
      </Button>
      <span>
        Trang {num(current)} / {num(Math.max(1, Math.ceil(total / 25)))}
      </span>
      <Button variant="outline" size="sm" disabled={current * 25 >= total} onClick={() => change(current + 1)}>
        Trang sau
      </Button>
    </div>
  );
}

export function Users({
  app,
  data,
  filter,
  cash,
  change,
}: Props & { data: InsightUsers; change: (q: InsightFilter) => void }) {
  const { items, total, totals: t } = data;
  const sort = filter.sort ?? "profit";
  const direction = filter.direction ?? "asc";
  return (
    <>
      <div className="panel space-y-4 p-4 sm:p-5">
        <Figures
          values={{
            "Người dùng": num(total),
            "Yêu cầu": num(t.requests),
            "Lần gọi dịch vụ": num(t.calls),
            "Credit đã thu": num(t.credits),
            "Doanh thu phân bổ": usd(t.revenue),
            "Giá vốn đã biết": usd(t.cost),
            "Giá vốn Free": usd(t.freeCost),
            "Lãi đóng góp": signed(t.profit),
          }}
        />
        <Reliability totals={t} cash={cash} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="section-title">{num(total)} người dùng trong kỳ</h3>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label="Sắp xếp theo"
            value={sort}
            onChange={(e) => {
              const field = e.target.value as InsightFilter["sort"];
              change({ ...filter, sort: field, direction: field === "profit" ? "asc" : "desc", page: 1 });
            }}
          >
            {Object.entries(sortLabels)
              .filter(([id]) => id !== "net" || cash)
              .map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
          </NativeSelect>
          <Button
            variant="outline"
            onClick={() => change({ ...filter, direction: direction === "asc" ? "desc" : "asc", page: 1 })}
          >
            {direction === "asc" ? <ArrowUp /> : <ArrowDown />}
            {direction === "asc"
              ? sort === "profit"
                ? "Lỗ nhiều nhất"
                : "Tăng dần"
              : sort === "profit"
                ? "Lãi nhiều nhất"
                : "Giảm dần"}
          </Button>
        </div>
      </div>
      {!items.length ? (
        <p className="panel p-5">Không tìm thấy người dùng phù hợp.</p>
      ) : (
        <>
          <div className="panel px-4">
            <table className="insight-table">
              <thead>
                <tr>
                  <th scope="col">Người dùng / Gói</th>
                  <th scope="col">Yêu cầu</th>
                  <th scope="col">Lần gọi</th>
                  {cash && <th scope="col">Thu ròng</th>}
                  <th scope="col">Doanh thu phân bổ</th>
                  <th scope="col">Giá vốn</th>
                  <th scope="col">{sort === "subsidy" ? "Chi phí quà" : "Giá vốn Free"}</th>
                  <th scope="col">Lãi đóng góp</th>
                </tr>
              </thead>
              <tbody>
                {items.map(({ userId, email, plans: tiers, totals: v }) => (
                  <tr key={userId}>
                    <td>
                      <Link
                        className="insight-link"
                        to="/apps/$app/reports"
                        params={{ app }}
                        search={{ tab: "users", insight: { ...filter, userId } }}
                      >
                        {email || userId}
                      </Link>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {tiers.map((k) => plans[k]).join(" · ") || "Chưa rõ gói"}
                      </div>
                    </td>
                    <td data-label="Yêu cầu">{num(v.requests)}</td>
                    <td data-label="Lần gọi">{num(v.calls)}</td>
                    {cash && <td data-label="Thu ròng">{usd(v.net)}</td>}
                    <td data-label="Doanh thu phân bổ">
                      {usd(v.revenue)}
                      {v.unknownRevenue > 0 && <small className="block">Chưa đủ</small>}
                    </td>
                    <td data-label="Giá vốn">
                      {usd(v.cost)}
                      {v.missing > 0 && <small className="block">Thiếu {num(v.missing)} lượt</small>}
                    </td>
                    {sort === "subsidy" ? (
                      <td data-label="Chi phí quà">{usd(v.subsidy)}</td>
                    ) : (
                      <td data-label="Giá vốn Free">{usd(v.freeCost)}</td>
                    )}
                    <td data-label="Lãi đóng góp">
                      <strong className="font-semibold">{signed(v.profit)}</strong>
                      {v.profit !== null && (v.estimated > 0 || v.estimatedFees > 0) && (
                        <small className="block">Tạm tính</small>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-muted-foreground">
            Chọn người dùng để xem từng lượt và đơn. Giá vốn Free tính theo gói lúc sử dụng.
          </p>
        </>
      )}
      <Pages total={total} current={filter.page ?? 1} change={(page) => change({ ...filter, page })} />
    </>
  );
}

function Request({ app, job: j }: { app: string; job: InsightDetail["jobs"][number] }) {
  const t = j.totals;
  return (
    <details className="border-t">
      <summary>
        <span className="inline-grid w-[92%] gap-2 align-top sm:grid-cols-[1.4fr_1fr_1fr]">
          <span>
            {display(kinds, j.kind)} · {j.model}
            <small className="block text-muted-foreground">{at(j.createdAt)} UTC</small>
          </span>
          <span>
            {plans[j.plan]} · {display(statuses, j.status)}
            <small className="block text-muted-foreground">{j.provider}</small>
          </span>
          <span className="sm:text-right">
            {t.missing ? "Thiếu giá vốn" : t.running ? "Đang chờ chi phí" : usd(t.cost)}
            <small className="block text-muted-foreground">{num(t.credits)} credit</small>
          </span>
        </span>
      </summary>
      <div className="space-y-4 rounded-lg bg-muted/60 p-4">
        <p>Mã yêu cầu {j.jobId}</p>
        <Figures
          values={{
            "Đơn vị": j.units === null ? "—" : num(j.units) + " " + display(units, j.unit ?? ""),
            "Lần gọi": num(t.calls),
            Giữ: num(t.heldCredits),
            "Đã hoàn": num(t.returnedCredits),
            "Doanh thu": usd(t.unknownRevenue || t.heldCredits ? null : t.revenue),
            "Phí phân bổ": usd(t.unknownFees || t.heldCredits ? null : t.fee),
            "Theo số liệu dịch vụ": usd(t.confirmed),
            "Ước tính": usd(t.estimated),
            "Dự phòng": usd(t.pending),
            "Lãi đóng góp": signed(t.profit),
          }}
        />
        <Reliability totals={t} cash={false} />
        {j.lots.map((l) => (
          <div key={l.funding + "/" + l.lotId} className="space-y-2 border-t pt-3">
            <h4 className="font-medium">
              {funding[l.funding]}
              {l.channel && " · " + l.channel}
              {l.lotId !== "—" && " · Lô " + l.lotId}
            </h4>
            <Figures
              values={{
                Credit: num(l.credits),
                "Doanh thu": usd(l.revenue),
                Phí: usd(l.fee),
                "Giá vốn": usd(t.missing || t.running ? null : l.cost),
              }}
            />
          </div>
        ))}
        {j.calls.map((c, i) => (
          <div className="space-y-2 border-t pt-3" key={i}>
            <h4 className="font-medium">
              Lần gọi {i + 1} · {at(c.at)} UTC · {c.status === "done" ? "Hoàn tất" : display(statuses, c.status)} ·{" "}
              {c.billed ? "Có thu credit" : "Không thu credit"}
            </h4>
            <Figures
              values={{
                "Token vào": num(c.input),
                "Dùng lại": num(c.cached),
                "Token ra": num(c.output),
                [c.estimated ? "Giá vốn ước tính" : "Giá vốn"]: usd(c.status === "running" ? null : c.cost),
              }}
            />
          </div>
        ))}
        {j.kind !== "agent.chat.v1" && (
          <Link
            to="/apps/$app/reports"
            params={{ app }}
            className="insight-link"
            search={{ tab: "usage", filter: { jobId: j.jobId, from: "1970-01-01", to: "9999-12-31" } }}
          >
            Lịch sử đối soát giá vốn
          </Link>
        )}
      </div>
    </details>
  );
}

export function UserDetail({
  app,
  data,
  filter,
  cash,
  page,
}: Props & { data: InsightDetail; page: (n: number) => void }) {
  const { user: u, jobs, orders } = data;
  const total = Math.max(data.jobCount, data.orderCount);
  const current = filter.page ?? 1;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="section-title">{u.email || u.userId}</h3>
          <p className="text-muted-foreground">
            {u.userId} · {u.plans.map((v) => plans[v]).join(" / ") || "Chưa rõ gói"}
          </p>
        </div>
        <p>
          Số dư hiện tại <strong className="font-semibold">{count(u.balance)} credit</strong>
        </p>
      </div>
      <Summary totals={u.totals} daily={data.daily} cash={cash} />
      <section className="panel p-4 sm:p-5">
        <h3 className="section-title mb-4">Yêu cầu có hoạt động trong kỳ ({num(data.jobCount)})</h3>
        {data.jobCount > u.totals.requests && (
          <p className="mb-4 text-muted-foreground">Gồm cả tin nhắn mở trước kỳ có phát sinh lần gọi trong kỳ.</p>
        )}
        {!jobs.length && <p>Trang này chưa có yêu cầu.</p>}
        {jobs.map((job) => (
          <Request key={job.jobId} job={job} app={app} />
        ))}
      </section>
      {cash && (
        <section className="panel p-4 sm:p-5">
          <h3 className="section-title mb-4">Đơn hàng ({num(data.orderCount)})</h3>
          {!orders.length && <p>Trang này chưa có đơn.</p>}
          {orders.map((o) => (
            <details key={o.channel + "/" + o.orderId} className="border-t">
              <summary>
                {at(o.at)} UTC · {o.channel} · {money(o)}
              </summary>
              <div className="space-y-3 pb-4">
                <p>Mã đơn {o.orderId}</p>
                <Figures
                  values={{
                    "Tiền thu": usd(o.gross),
                    [o.estimated ? "Phí ước tính" : "Phí"]: usd(o.fee),
                    Hoàn: usd(o.refund),
                    ...(o.currency === "VND" ? { "Tỷ giá VND/USD": count(o.vndPerUsd) } : {}),
                  }}
                />
                {(o.gross === null || o.fee === null) && (
                  <Link
                    className="insight-link"
                    to="/apps/$app/reports"
                    params={{ app }}
                    search={{ tab: "sources", insight: { from: filter.from, to: filter.to } }}
                  >
                    Kiểm tra tỷ giá và phí
                  </Link>
                )}
              </div>
            </details>
          ))}
        </section>
      )}
      {total > 25 && <p className="text-muted-foreground">Mỗi trang hiển thị tối đa 25 dòng cho từng danh sách.</p>}
      <Pages total={total} current={current} change={page} />
    </>
  );
}
