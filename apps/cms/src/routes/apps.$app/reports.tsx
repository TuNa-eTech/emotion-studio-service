import { formatNumber, formatRate } from "@/lib/format";
import { KpiPanel } from "@/components/reports/kpis";
import { Activity, Comparison } from "@/components/reports/comparison";
import { InsightReports } from "@/components/reports/insights";
import "@/components/reports/reports.css";
import {
  ReportFilter,
  ReportCsv,
  FinancialReport,
  StudioPermissions,
  InsightFilter,
  type ReportJob,
} from "@app-hub/contracts";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { PageHeader } from "@/components/page";
import { Result, useRead } from "@/components/ai/shared";
import { ImportCosts, Rules, usd, scopes } from "@/components/reports/tools";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";

const tabs = {
  overview: "Tổng quan kinh doanh",
  users: "Theo người dùng",
  sources: "Nguồn thu và chi phí",
  usage: "Lãi theo lượt",
  cash: "Đơn thanh toán",
  adoption: "Nhu cầu Pro",
  alerts: "Cảnh báo",
  import: "Đối soát",
};
const keys = Object.keys(tabs) as (keyof typeof tabs)[];
const search = z.object({
  tab: z.enum(keys).optional(),
  filter: ReportFilter.optional(),
  insight: InsightFilter.optional(),
  detailPage: z.int().positive().max(10000000).optional(),
});
export const Route = createFileRoute("/apps/$app/reports")({
  validateSearch: search,
  component: Page,
});
function Page() {
  const { app } = Route.useParams();
  const permissions = useRead(app, "permissions", StudioPermissions);
  return (
    <div className="reports mx-auto max-w-6xl space-y-5 text-sm">
      <PageHeader title="Chi phí và lợi nhuận" description={app + " / USD / Giờ UTC"} />
      <Result query={permissions}>
        {(roles) =>
          roles.includes("view") ? (
            <Dashboard key={app} app={app} roles={roles} />
          ) : (
            <p role="alert">Bạn chưa có quyền xem báo cáo của ứng dụng này.</p>
          )
        }
      </Result>
    </div>
  );
}
const dimensions = {
  model: "Model",
  quality: "Mức chất lượng",
  provider: "Dịch vụ",
  providerAccountId: "Tài khoản dịch vụ",
  kind: "Loại tác vụ",
  jobId: "Mã tác vụ",
};
const sources = {
  trial: "Trial",
  pro: "Pro",
  topup: "Nạp thêm",
  manual: "Cấp tay",
};
const adoption = {
  trial: "Tài khoản Trial",
  manual: "Pro cấp tay",
  firstPro: "Mua Pro lần đầu",
  renewals: "Đơn gia hạn",
  topups: "Đơn nạp thêm",
  firstSuccess: "Tài khoản thành công lần đầu",
  failed: "Tác vụ thất bại",
  denied: "Yêu cầu thiếu credit",
  deniedUsers: "Tài khoản thiếu credit",
};
const date = (n: number | null) => (n === null ? "—" : new Date(n).toISOString().slice(0, 19).replace("T", " "));
function Metrics({ values }: { values: Record<string, string | number> }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-5 py-3 md:grid-cols-4">
      {Object.entries(values).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd className="mt-1 text-base">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function Job({ j }: { j: ReportJob }) {
  return (
    <details open={!!Route.useSearch().filter?.jobId} className="border-t">
      <summary>
        <span className="inline-grid w-[92%] gap-1 align-top sm:grid-cols-[2fr_2fr_1fr_1fr]">
          <span>
            {j.model} / {j.quality}
            <br />
            {date(j.createdAt)}
          </span>
          <span>
            {j.userId}
            <br />
            {j.kind}
          </span>
          <span>{j.credits.toLocaleString("vi-VN")} credit</span>
          <span className="sm:text-right">
            {usd(j.profit)}
            <br />
            {j.costSource === "unsubmitted"
              ? "Chưa gửi"
              : j.missing
                ? "Thiếu vốn"
                : j.actualMicros !== null
                  ? "Đã xác minh vốn"
                  : j.closedAt
                    ? "Ước tính"
                    : "Đang chạy"}
          </span>
        </span>
      </summary>
      <div className="space-y-3 bg-muted/40 p-4">
        <p>
          Tác vụ {j.jobId} / {j.status}
        </p>
        <p>
          {j.provider} / {j.providerAccountId} / Mã ngoài {j.externalId ?? "—"}
        </p>
        <Metrics
          values={{
            "Credit đang giữ": j.heldCredits,
            "Credit đã trả": j.returnedCredits,
            "Doanh thu": usd(j.revenue),
            Phí: usd(j.fee),
            "Dự toán": usd(j.budgetMicros),
            "Ước tính": usd(j.estimatedMicros),
            "Thực tế": usd(j.actualMicros),
            "Nguồn vốn": j.costSource ?? "—",
            "Đơn vị": j.units === null ? "—" : j.units + " " + j.unit,
            "Xác minh": date(j.verifiedAt),
            Gửi: date(j.submittedAt),
            Đóng: date(j.closedAt),
          }}
        />
        {j.lots.map((l) => (
          <p key={l.lotId}>
            Lô {l.lotId} / {l.source} / Đơn{" "}
            {l.orderId ?? (l.source === "pro" || l.source === "topup" ? "chưa ghép" : "không áp dụng")}. Đã thu hồi{" "}
            {l.reversed} credit.
            <br />
            Giữ {l.held}, thu {l.charged ?? "—"}, hoàn sau thu {l.adjusted} trên {l.amount} credit. Phân bổ{" "}
            {usd(l.revenue)}, phí {l.feeEstimated ? "ước tính " : ""}
            {usd(l.fee)}.
          </p>
        ))}
        {j.changes.map((c) => (
          <p key={c.reference}>
            {date(c.at)} / {c.actor} / {c.reference} / {c.reason}. Trước {usd(c.previous)}, sau {usd(c.actualMicros)}.
          </p>
        ))}
      </div>
    </details>
  );
}
function Dashboard({ app, roles }: { app: string; roles: string[] }) {
  const [now] = useState(() => date(Date.now()).slice(0, 10));
  const query = Route.useSearch();
  const tab = query.tab ?? (query.filter ? "usage" : "overview");
  const current = tab === "overview" || tab === "users" || tab === "sources";
  const month = { from: now.slice(0, 8) + "01", to: now };
  const { from, to, userId } = (current ? query.insight : query.filter) ?? { ...month, userId: undefined };
  const review = roles.includes("review");
  return (
    <>
      <nav className="flex flex-wrap border-b" aria-label="Báo cáo">
        {keys
          .filter((k) => k !== "import" || review)
          .map((k) => (
            <Link
              key={k}
              to="/apps/$app/reports"
              params={{ app }}
              search={
                k === "overview" || k === "users" || k === "sources"
                  ? { tab: k, insight: { from, to, userId: k === "users" && tab !== "users" ? userId : undefined } }
                  : { tab: k, filter: { from, to, userId } }
              }
              aria-current={k === tab ? "page" : undefined}
            >
              {tabs[k]}
            </Link>
          ))}
      </nav>
      {current ? (
        <InsightReports
          key={tab}
          app={app}
          tab={tab}
          review={review}
          month={month}
          filter={query.insight ?? month}
          detailPage={query.detailPage ?? 1}
        />
      ) : (
        <ExistingReports app={app} roles={roles} month={month} />
      )}
    </>
  );
}
function ExistingReports({ app, roles, month }: { app: string; roles: string[]; month: ReportFilter }) {
  const { tab = "usage", filter = month } = Route.useSearch();
  const navigate = Route.useNavigate();
  const path = "/apps/" + app + "/reports/";
  const [reset, setReset] = useState(0);
  const [error, setError] = useState("");
  const review = roles.includes("review");
  const query = useQuery({
    queryKey: ["reports", app, filter],
    queryFn: () => request(FinancialReport, "POST", path + "query", filter),
    retry: false,
    gcTime: 0,
  });
  const refresh = () => void query.refetch();
  const page = filter.page ?? 1;
  const usage = tab === "usage";
  const change = (value: ReportFilter) => void navigate({ search: { tab, filter: value } });
  async function download() {
    try {
      const result = await request(ReportCsv, "POST", path + "export", filter);
      const a = document.createElement("a");
      a.download = "bao-cao-" + filter.from + "-" + filter.to + ".csv";
      a.href = URL.createObjectURL(new Blob(["\ufeff" + result.csv], { type: "text/csv;charset=utf-8" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch {
      setError("Không xuất được báo cáo. Kiểm tra quyền và thử lại.");
    }
  }
  return (
    <>
      {tab !== "alerts" && tab !== "import" && (
        <form
          className="space-y-3"
          key={JSON.stringify([filter, tab, reset])}
          onSubmit={(e) => {
            e.preventDefault();
            const input = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v));
            const parsed = ReportFilter.safeParse({
              ...input,
              ...(input.missing ? { missing: true } : {}),
            });
            if (!parsed.success) {
              setError("Kiểm tra mã và khoảng ngày. Ngày chốt phải từ ngày kết thúc trở đi.");
              return;
            }
            setError("");
            change(parsed.data);
          }}
        >
          <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_2fr_auto_auto]">
            <label>
              Từ ngày
              <Input name="from" type="date" required defaultValue={filter.from} />
            </label>
            <label>
              Đến ngày
              <Input name="to" type="date" required defaultValue={filter.to} />
            </label>
            <label>
              Mã người dùng
              <Input name="userId" defaultValue={filter.userId} />
            </label>
            <Button>Áp dụng</Button>
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                setReset(reset + 1);
                setError("");
                change(month);
              }}
            >
              Đặt lại
            </Button>
          </div>
          {tab === "adoption" && (
            <label className="sm:max-w-xs">
              Quan sát đến hết ngày (UTC)
              <Input type="date" name="observeThrough" defaultValue={filter.observeThrough ?? ""} />
              <span className="text-muted-foreground">Để trống để chốt theo ngày kết thúc.</span>
            </label>
          )}
          {usage && (
            <details open={Object.keys(filter).some((k) => !["from", "to", "page", "userId"].includes(k))}>
              <summary>Lọc tác vụ theo nguồn, model và dịch vụ</summary>
              <div className="grid gap-3 pb-3 sm:grid-cols-2 lg:grid-cols-4">
                {Object.entries(dimensions).map(([k, v]) => (
                  <label key={k}>
                    {v}
                    <Input name={k} defaultValue={filter[k as keyof typeof dimensions]} />
                  </label>
                ))}
                <label>
                  Nguồn credit
                  <select name="source" defaultValue={filter.source}>
                    <option value="">Tất cả</option>
                    {Object.entries(sources).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="self-end">
                  <span>
                    <input type="checkbox" name="missing" defaultChecked={filter.missing} /> Chỉ lượt thiếu giá vốn
                  </span>
                </label>
              </div>
              <Button>Áp dụng bộ lọc</Button>
            </details>
          )}
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      <Result query={query}>
        {(data) => {
          const { totals: t, cash: c, agent: a } = data;
          const count = usage ? t.count : c.count;
          const provisional = t.estimated || t.provisional || t.estimatedFees;
          return (
            <>
              {(usage || tab === "cash") && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-y py-4">
                    <div>
                      <h2 className="font-medium">
                        {usage ? "Lãi đóng góp" : "Tiền thu sau hoàn"}{" "}
                        {usage && (t.profit === null ? "chưa xác định" : provisional ? "tạm tính" : "")}
                      </h2>
                      <p className="money">{usd(usage ? t.profit : c.net)}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={refresh}>
                        Tải lại
                      </Button>
                      {review && (
                        <Button variant="outline" onClick={() => void download()}>
                          Xuất CSV toàn kỳ
                        </Button>
                      )}
                    </div>
                  </div>
                  {usage ? (
                    <>
                      <Metrics
                        values={{
                          [t.unknownRevenue ? "Doanh thu đã biết" : "Doanh thu phân bổ"]: usd(t.revenue),
                          "Phí phân bổ": usd(t.fee),
                          "Vốn xác nhận": usd(t.confirmed),
                          "Vốn ước tính": usd(t.estimated),
                          "Dự toán đang chạy": usd(t.pending),
                          "Đã xác minh trên lượt gửi": t.submitted
                            ? t.verified +
                              "/" +
                              t.submitted +
                              " (" +
                              ((100 * t.verified) / t.submitted).toFixed(1) +
                              "%)"
                            : "—",
                          "Credit thực thu": t.credits.toLocaleString("vi-VN"),
                          "Tỷ suất":
                            t.profit === null || !t.revenue ? "—" : ((100 * t.profit) / t.revenue).toFixed(2) + "%",
                        }}
                      />
                      <h3 className="font-semibold">Tin nhắn Emotion</h3>
                      <Metrics
                        values={{
                          "Tin nhắn": formatNumber(a.messages),
                          "Người dùng": formatNumber(a.people),
                          "Số lần gọi": formatNumber(a.calls),
                          "Lần gọi mỗi tin (trung vị)": formatNumber(a.medianCalls),
                          "Credit thực thu": formatNumber(a.credits),
                          "Chi phí tin nhắn": usd(a.costMicros),
                          "Lần gọi lỗi": formatRate(a.failedShare),
                          "Lần thu theo ước tính": formatRate(a.estimatedShare),
                          "Lượt chạy thử": formatNumber(a.tests),
                          "Chi phí chạy thử": usd(a.testCostMicros),
                        }}
                      />
                      <p role="status">
                        {a.issues
                          ? "Có " +
                            formatNumber(a.issues) +
                            " sai lệch. Kiểm tra ví, sổ credit và chi phí từng lần gọi."
                          : "Đã đối chiếu tiền giữ, credit đã thu và chi phí Emotion."}
                      </p>
                      <h3 className="font-semibold">Ảnh, video và âm thanh</h3>
                      <Activity totals={data.mediaTotals} />
                      <p>
                        {t.unknownRevenue} lượt chưa định giá, {t.missing} lượt thiếu vốn, {t.running} đang chạy,{" "}
                        {t.estimatedFees} lượt ước tính phí, {t.unknownFees} chưa rõ phí. Lọc nguồn lấy toàn bộ tác vụ
                        có dùng lô đó.
                      </p>
                      {!!t.count && <Comparison groups={data.groups} filter={filter} change={change} />}
                    </>
                  ) : (
                    <>
                      <Metrics
                        values={{
                          "Tiền hoàn": usd(c.refund),
                          "Đã phân bổ": usd(c.allocated),
                          "Còn tại đơn": usd(c.residual),
                          "Phí còn tại đơn": usd(c.feeResidue),
                          "Phí đã phân bổ": usd(c.allocatedFee),
                          "Phí hết hạn": usd(c.expiredFee),
                          Phí: usd(c.fee),
                          "Chưa phân bổ": usd(c.unused),
                          "Hết hạn": usd(c.expired),
                          "Phí chưa phân bổ": usd(c.unusedFee),
                          "Vốn AI trong kỳ": usd(t.confirmed + t.estimated),
                          [c.estimatedFees || t.provisional ? "Còn lại tạm tính" : "Còn lại sau phí và vốn"]: usd(
                            c.afterCost,
                          ),
                        }}
                      />
                      <p>
                        {c.unlinked} đơn chưa ghép lô, {c.estimatedFees} đơn ước tính phí, {c.unknownFees} chưa rõ phí.
                        {c.unattributed > 0 && ` Trong tổng thu có ${usd(c.unattributed)} chưa xác minh người mua. `}
                        Số dư của các đơn tính đến cuối kỳ, có cập nhật hoàn tiền và điều chỉnh muộn.
                      </p>
                    </>
                  )}
                  <h2 className="text-lg font-semibold">
                    {count} {usage ? "tác vụ" : "đơn thanh toán"}
                  </h2>
                  {usage && count > 25 && (
                    <div>
                      <h3 className="font-medium">Trang {page}</h3>
                      <Activity totals={data.pageTotals} />
                    </div>
                  )}
                  {!count && <p>{usage ? "Chưa có tác vụ ảnh, video hoặc âm thanh." : "Chưa có đơn thanh toán."}</p>}
                  <div>
                    {usage
                      ? data.jobs.map((j) => <Job key={j.jobId} j={j} />)
                      : data.orders.map((o) => (
                          <details key={o.orderId} className="border-t">
                            <summary>
                              {date(o.paidAt)} / {o.kind} / {o.orderId} / {usd(o.gross - o.refund)}
                            </summary>
                            <p>
                              {o.userId ?? "Chưa xác minh người mua"} / {o.linked ? "Đã ghép lô" : "Chưa ghép lô"}
                            </p>
                            <Metrics
                              values={{
                                "Giá bán": usd(o.gross),
                                "Đã phân bổ": usd(o.allocated),
                                "Còn tại đơn": usd(o.residual),
                                "Phí đã phân bổ": usd(o.allocatedFee),
                                "Phí hết hạn": usd(o.expiredFee),
                                "Phí còn tại đơn": usd(o.feeResidue),
                                "Credit thu hồi": o.reversed,
                                "Credit chưa thu hồi được": o.unrecovered,
                                Hoàn: usd(o.refund),
                                [o.feeEstimated ? "Phí ước tính" : "Phí"]: usd(o.fee),
                                "Số bản ghi phí": o.feeChanges.length,
                                "Chưa dùng": usd(o.unused),
                                "Phí chưa phân bổ": usd(o.unusedFee),
                                "Hết hạn": usd(o.expired),
                              }}
                            />
                            {o.feeChanges.map((entry, i) => (
                              <p key={i}>
                                {date(entry.observedAt)} / Phí cổng thanh toán {usd(entry.fee)}
                              </p>
                            ))}
                          </details>
                        ))}
                  </div>
                  {(count > 25 || page > 1) && (
                    <div className="flex items-center justify-between">
                      <Button
                        variant="outline"
                        disabled={page === 1}
                        onClick={() => change({ ...filter, page: page - 1 })}
                      >
                        Trang trước
                      </Button>
                      Trang {page}
                      <Button
                        variant="outline"
                        disabled={page * 25 >= count}
                        onClick={() => change({ ...filter, page: page + 1 })}
                      >
                        Trang sau
                      </Button>
                    </div>
                  )}
                </>
              )}
              {tab === "adoption" && (
                <>
                  <KpiPanel data={data.kpis} />
                  <h2 className="text-lg font-semibold">Số đếm trong kỳ, gồm cả tác vụ mô phỏng</h2>
                  <Metrics
                    values={Object.fromEntries(
                      Object.entries(data.adoption).map(([k, v]) => [adoption[k as keyof typeof adoption], v]),
                    )}
                  />
                  <p>
                    Mỗi mã yêu cầu thiếu credit chỉ tính một lần trên mỗi tài khoản. Lần mua và lần tạo thành công đầu
                    tiên xét trên toàn bộ lịch sử.
                  </p>
                </>
              )}
              {tab === "import" &&
                (review ? (
                  <ImportCosts path={path} refresh={refresh} />
                ) : (
                  <p role="alert">Bạn chưa có quyền đối soát.</p>
                ))}
              {tab === "alerts" && (
                <>
                  {roles.includes("edit") && <Rules path={path} refresh={refresh} rules={data.rules} />}
                  <h2 className="text-lg font-semibold">Cảnh báo theo kỳ UTC</h2>
                  {!data.alerts.length && <p>Chưa phát sinh cảnh báo.</p>}
                  {data.alerts.map((a) => {
                    const from = a.cycle === "month" ? a.period + "-01" : a.period;
                    const end = new Date(from);
                    if (a.cycle === "month") end.setUTCMonth(end.getUTCMonth() + 1, 0);
                    return (
                      <div className="space-y-2 border-t py-3" key={JSON.stringify(a)}>
                        <p>
                          {a.active ? "Đang cảnh báo" : "Đã đóng"} /{" "}
                          {a.reason === "missing" ? "Thiếu giá vốn" : "Đạt ngưỡng"} / {scopes[a.scope]} {a.target} /{" "}
                          {a.period}
                        </p>
                        <p>
                          Thực {usd(a.confirmed)}, ước tính {usd(a.estimated)}, đang chạy {usd(a.pending)}, thiếu{" "}
                          {a.missing} lượt. Ngưỡng {usd(a.limitMicros)}.
                        </p>
                        <Link
                          className="inline-block py-2 underline"
                          to="/apps/$app/reports"
                          params={{ app }}
                          search={{
                            tab: "usage",
                            filter: {
                              from,
                              to: date(+end).slice(0, 10),
                              missing: a.reason === "missing",
                              ...(a.scope === "app" ? {} : { [a.scope]: a.target }),
                            },
                          }}
                        >
                          Xem tác vụ
                        </Link>
                      </div>
                    );
                  })}
                </>
              )}
            </>
          );
        }}
      </Result>
    </>
  );
}
