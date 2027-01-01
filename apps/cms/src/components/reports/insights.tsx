import { InsightFilter, InsightOverview, InsightUsers, InsightDetail, ReportCsv } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Result } from "@/components/ai/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ApiRequestError, request } from "@/lib/api";
import { funding, plans, statuses } from "./insight-summary";
import { Overview, Sources } from "./insight-sources";
import { UserDetail, Users } from "./insight-users";
import { ManualSales } from "./manual-sales";
import "./insights.css";

type Props = {
  app: string;
  tab: "overview" | "users" | "sources";
  month: InsightFilter;
  filter: InsightFilter;
  review: boolean;
  detailPage: number;
};
const dimensions = {
  channel: "Kênh thu",
  provider: "Dịch vụ",
  providerAccountId: "Mã tài khoản dịch vụ",
  model: "Model",
  kind: "Loại tác vụ",
  status: "Trạng thái",
};
function periods(month: InsightFilter) {
  const since = (days: number) => new Date(Date.parse(month.to) - (days - 1) * 86400000).toISOString().slice(0, 10);
  return { "Hôm nay": month.to, "7 ngày": since(7), "30 ngày": since(30), "Tháng này": month.from };
}
function includesCash(q: InsightFilter) {
  return !(q.plan || q.funding || q.provider || q.providerAccountId || q.kind || q.model || q.status);
}
function Filters({
  month,
  filter,
  search,
  users,
  apply,
}: Pick<Props, "month" | "filter"> & {
  search: string;
  users: boolean;
  apply: (next: InsightFilter, search: string) => void;
}) {
  const [error, setError] = useState("");
  const [reset, setReset] = useState(0);
  const extra = Object.keys(dimensions).some((k) => filter[k as keyof typeof dimensions]);
  const lookingUp = users && !filter.userId;
  return (
    <form
      aria-label="Bộ lọc báo cáo"
      key={JSON.stringify([filter, search, reset])}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const input = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => String(v).trim()));
        const parsed = InsightFilter.safeParse({
          ...input,
          userId: filter.userId,
          sort: filter.sort,
          direction: filter.direction,
        });
        if (!parsed.success) return setError("Kiểm tra khoảng ngày và giá trị các bộ lọc.");
        setError("");
        const { search: text, ...next } = parsed.data;
        if (next.sort === "net" && !includesCash(next)) {
          next.sort = "profit";
          next.direction = "asc";
        }
        apply(next, text ?? "");
      }}
    >
      <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Chọn nhanh kỳ UTC">
        {Object.entries(periods(month)).map(([label, from]) => {
          const active = from === filter.from && month.to === filter.to;
          return (
            <Button
              key={label}
              type="button"
              size="sm"
              variant={active ? "secondary" : "ghost"}
              aria-pressed={active}
              onClick={() => {
                setError("");
                apply({ ...filter, from, to: month.to, page: 1 }, search);
              }}
            >
              {label}
            </Button>
          );
        })}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex-[1_1_8rem] sm:max-w-48">
          Từ ngày
          <Input name="from" type="date" required defaultValue={filter.from} />
        </label>
        <label className="flex-[1_1_8rem] sm:max-w-48">
          Đến ngày
          <Input name="to" type="date" required defaultValue={filter.to} />
        </label>
        {lookingUp && (
          <label className="flex-[2_1_13rem]">
            Email hoặc mã người dùng
            <Input
              name="search"
              type="search"
              autoComplete="off"
              maxLength={320}
              defaultValue={search}
              placeholder="Tìm trong ứng dụng này"
            />
          </label>
        )}
        {users && (
          <>
            <label className="flex-[1_1_8rem]">
              Gói khi dùng
              <NativeSelect className="w-full" name="plan" defaultValue={filter.plan}>
                <option value="">Tất cả</option>
                {Object.entries(plans).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </label>
            <label className="flex-[1_1_9rem]">
              Nguồn credit
              <NativeSelect className="w-full" name="funding" defaultValue={filter.funding}>
                <option value="">Tất cả</option>
                {Object.entries(funding).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </NativeSelect>
            </label>
          </>
        )}
        <Button>Áp dụng</Button>
        <Button
          variant="outline"
          type="button"
          onClick={() => {
            setReset(reset + 1);
            setError("");
            apply({ ...month, userId: filter.userId }, "");
          }}
        >
          Đặt lại
        </Button>
      </div>
      {users && (
        <details open={extra}>
          <summary className="font-medium text-subtle">Lọc theo kênh, dịch vụ, model và trạng thái</summary>
          <div className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Object.entries(dimensions).map(([k, v]) => (
              <label key={k}>
                {v}
                {k === "status" ? (
                  <NativeSelect className="w-full" name={k} defaultValue={filter.status}>
                    <option value="">Tất cả</option>
                    {Object.entries(statuses).map(([id, text]) => (
                      <option key={id} value={id}>
                        {text}
                      </option>
                    ))}
                  </NativeSelect>
                ) : (
                  <Input
                    name={k}
                    maxLength={320}
                    defaultValue={filter[k as keyof typeof dimensions]}
                    placeholder={k === "kind" ? "agent.chat.v1" : "Tất cả"}
                  />
                )}
              </label>
            ))}
            <Button variant="outline">Áp dụng bộ lọc</Button>
          </div>
        </details>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function ExportButton({ path, filter }: { path: string; filter: InsightFilter }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function download() {
    setBusy(true);
    setError(false);
    try {
      const { csv } = await request(ReportCsv, "POST", path + "users/export", { ...filter, page: undefined });
      const link = document.createElement("a");
      link.download = "nguoi-dung-" + filter.from + "-" + filter.to + ".csv";
      link.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }));
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button disabled={busy} variant="outline" onClick={() => void download()}>
        <Download />
        {busy ? "Đang xuất…" : "Xuất CSV toàn kỳ"}
      </Button>
      {error && <p role="alert">Chưa xuất được CSV. Kiểm tra quyền và thử lại.</p>}
    </>
  );
}

export function InsightReports({ app, tab, filter, month, review, detailPage }: Props) {
  const navigate = useNavigate({ from: "/apps/$app/reports" });
  const path = "/apps/" + app + "/reports/";
  // Giữ nội dung tìm kiếm có thể chứa email trong tab, không chuyển sang lịch sử URL.
  const [search, setSearch] = useState("");
  const change = (insight: InsightFilter, page?: number) =>
    void navigate({ search: { tab, insight, detailPage: page } });
  const users = tab === "users";
  const detail = users && !!filter.userId;
  const cash = includesCash(filter);
  const listFilter = { ...filter, search: search || undefined };
  const detailFilter = { ...filter, page: detailPage };
  const base = { retry: false, gcTime: 0 };
  const overview = useQuery({
    ...base,
    enabled: !users,
    queryKey: ["reports", app, "overview", filter],
    queryFn: () => request(InsightOverview, "POST", path + "overview", filter),
  });
  const list = useQuery({
    ...base,
    enabled: users && !detail,
    queryKey: ["reports", app, "users", listFilter],
    queryFn: () => request(InsightUsers, "POST", path + "users", listFilter),
  });
  const person = useQuery({
    ...base,
    enabled: detail,
    queryKey: ["reports", app, "detail", detailFilter],
    queryFn: () => request(InsightDetail, "POST", path + "users/detail", detailFilter),
  });
  const query = detail ? person : users ? list : overview;
  return (
    <div className="insights min-w-0 space-y-5">
      {detail && (
        <Link
          className="inline-flex items-center gap-2 font-medium text-accent-foreground hover:underline"
          to="/apps/$app/reports"
          params={{ app }}
          search={{ tab, insight: { ...filter, userId: undefined } }}
        >
          <ArrowLeft className="size-4" />
          Danh sách người dùng
        </Link>
      )}
      <Filters
        month={month}
        filter={filter}
        search={search}
        users={users}
        apply={(next, text) => {
          if (!detail) setSearch(text);
          change(next);
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
        <div>
          <h2 className="text-lg font-semibold">
            {detail
              ? "Chi tiết người dùng"
              : users
                ? "Sử dụng và lãi theo người dùng"
                : tab === "sources"
                  ? "Nguồn thu và chi phí"
                  : "Tổng quan kinh doanh"}
          </h2>
          {overview.data?.environment === "sandbox" && (
            <p className="text-muted-foreground">Môi trường thử · Dữ liệu thử</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}>
            <RefreshCw />
            Tải lại
          </Button>
          {review && users && !detail && <ExportButton path={path} filter={listFilter} />}
        </div>
      </div>
      {users && (!cash || filter.channel) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-accent px-3 py-2 text-accent-foreground">
          <p>
            {!cash
              ? "Đang lọc theo sử dụng. Dòng tiền được ẩn khi lọc tác vụ hoặc nguồn credit."
              : "Đang lọc theo kênh thu."}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => change({ from: filter.from, to: filter.to, userId: filter.userId })}
          >
            Xem toàn kỳ
          </Button>
        </div>
      )}
      {detail && person.error instanceof ApiRequestError && person.error.status === 404 ? (
        <p role="status" className="panel p-5">
          Chưa có dữ liệu cho người dùng này. Chọn kỳ khác hoặc bỏ bớt bộ lọc.
        </p>
      ) : detail ? (
        <Result query={person}>
          {(data) => (
            <UserDetail app={app} data={data} cash={cash} filter={detailFilter} page={(page) => change(filter, page)} />
          )}
        </Result>
      ) : users ? (
        <Result query={list}>
          {(data) => <Users app={app} data={data} cash={cash} filter={filter} change={change} />}
        </Result>
      ) : (
        <Result query={overview}>
          {(data) =>
            tab === "overview" ? (
              <Overview app={app} data={data} filter={filter} />
            ) : (
              <Sources app={app} data={data} filter={filter} />
            )
          }
        </Result>
      )}
      {tab === "sources" && (
        <div className="panel p-4 sm:p-5">
          <ManualSales app={app} review={review} />
        </div>
      )}
    </div>
  );
}
