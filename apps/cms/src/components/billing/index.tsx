import "./billing.css";
import { BillingOverview, SetSales, StudioPermissions } from "@app-hub/contracts";
import { useQuery } from "@tanstack/react-query";
import { useContext, useState } from "react";
import { GrantDialog } from "@/components/grants/dialog";
import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/api";
import { Context, Loading, useBilling, Action, row, grid, date, money } from "./shared";
import { Offers } from "./offers";
import { Orders, Issues, Events, Subscriptions } from "./operations";

export function Billing({ app }: { app: string }) {
  const query = useQuery({
    queryKey: ["studio", app, "permissions"],
    queryFn: () => request(StudioPermissions, "GET", "/apps/" + app + "/ai/permissions"),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const p = query.data;
  if (query.isError || !p || (query.isFetching && !p.length)) return <Loading query={query} />;
  if (!p.includes("view")) return <p role="alert">Bạn không có quyền xem thanh toán của ứng dụng này.</p>;
  return (
    <Context.Provider
      value={{ app, edit: p.includes("edit"), publish: p.includes("publish"), review: p.includes("review") }}
    >
      <Dashboard />
    </Context.Provider>
  );
}
function Dashboard() {
  const permissions = useContext(Context);
  const { publish, review } = permissions;
  const query = useBilling(BillingOverview, "overview");
  const o = query.data;
  const connected = !!(o?.allowedByConfig && o.organizationId && o.apiTokenSet && !query.isError);
  const [tab, setTab] = useState("Tổng quan");
  const tabs = ["Tổng quan", "Bảng giá", "Đơn hàng", "Thuê bao", "Cần xem xét", ...(review ? ["Đối soát"] : [])];
  return (
    <div className="billing mx-auto max-w-6xl space-y-6 text-sm tabular-nums [overflow-wrap:anywhere]">
      <PageHeader
        title="Thanh toán"
        actions={<>
          <Button variant="outline" asChild><Link to="/apps/$app/licenses" params={{app: permissions.app}} search={{tab: "history"}}>Lịch sử cấp</Link></Button>
          {review && <GrantDialog app={permissions.app} mode="sale" />}
        </>}
        description={
          o && !query.isError
            ? (o.environment === "sandbox" ? "Polar thử nghiệm" : "Polar chính thức") +
              " / " +
              (o.selling ? "Đang nhận đơn mới" : "Đang đóng bán")
            : "Cấu hình Polar và tra cứu giao dịch."
        }
      />
      <nav aria-label="Thanh toán" className={row}>
        {tabs.map((t) => (
          <Button
            key={t}
            aria-pressed={tab === t}
            variant={tab === t ? "default" : "outline"}
            onClick={() => setTab(t)}
          >
            {t}
          </Button>
        ))}
      </nav>
      <Context.Provider value={{ ...permissions, review: review && connected }}>
      <section className="min-w-0 rounded-xl border bg-card p-4 sm:p-6">
        {tab === "Tổng quan" ? (
          !o || query.isError ? (
            <Loading query={query} />
          ) : (
            <div className="space-y-6">
              <h2 className="text-lg font-semibold">
                {o.published
                  ? "Bảng giá v" +
                    o.published.version +
                    " / Pro " +
                    money(o.published.values.proPriceCents) +
                    " mỗi tháng"
                  : "Chưa công bố bảng giá"}
              </h2>
              <dl className={grid}>
                {Object.entries({
                  "Tổ chức Polar": o.organizationId || "Chưa đặt",
                  "Bán trong ứng dụng": o.salesEnabled ? "Bật" : "Tắt",
                  "Cấu hình máy chủ": o.allowedByConfig ? "Cho phép" : "Chặn",
                  "Khóa API Polar": o.apiTokenSet ? "Đã đặt" : "Thiếu",
                  "Khóa webhook": o.webhookSecretSet ? "Đã đặt" : "Thiếu",
                  "Sổ credit": o.ledgerReady ? "Sẵn sàng" : "Chưa kết nối",
                  "Sự kiện chờ": o.pendingEvents,
                  "Cần xem xét": o.openIssues,
                  "Đối soát gần nhất": date(o.lastReconciledAt),
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="font-medium">{v}</dd>
                  </div>
                ))}
              </dl>
              <p>
                {o.apiTokenSet && o.webhookSecretSet
                  ? "Hãy đối chiếu sản phẩm ở Bảng giá để kiểm tra quyền truy cập Polar."
                  : "Có thể chuẩn bị giá tại Bảng giá. Cần kết nối Polar và cấu hình webhook trước khi mở bán."}{" "}
                Tạm dừng chỉ chặn phiên mới, đơn đã thu vẫn được xử lý.
              </p>
              {publish ? (
                <Action
                  key={String(o.salesEnabled)}
                  schema={BillingOverview}
                  method="PUT"
                  path="sales"
                  disabled={
                    !o.salesEnabled &&
                    (!o.allowedByConfig || !o.apiTokenSet || !o.webhookSecretSet || !o.ledgerReady || !o.published)
                  }
                  label={o.salesEnabled ? "Tạm dừng bán" : "Bật bán trong ứng dụng"}
                  body={(_, reason) => SetSales.parse({ reason, enabled: !o.salesEnabled })}
                />
              ) : (
                <p>Bạn cần quyền công bố để thay đổi trạng thái bán.</p>
              )}
            </div>
          )
        ) : tab === "Bảng giá" ? (
          !o || query.isError ? <Loading query={query}/> : <Offers key={String(connected)+o.organizationId} connected={connected} />
        ) : tab === "Đơn hàng" ? (
          <Orders />
        ) : tab === "Thuê bao" ? (
          <Subscriptions />
        ) : tab === "Cần xem xét" ? (
          <Issues />
        ) : review ? (
          <Events connected={connected} />
        ) : null}
      </section>
      </Context.Provider>
    </div>
  );
}
