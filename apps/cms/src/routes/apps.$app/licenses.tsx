import { StudioPermissions } from "@app-hub/contracts";
import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { useRead } from "@/components/ai/shared";
import { Collection } from "@/components/collection";
import { GrantDialog } from "@/components/grants/dialog";
import { History } from "@/components/grants/history";
import { RevokeLicense } from "@/components/grants/revoke";
import { PageHeader, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { LICENSE_STATUS_LABELS, PLAN_LABELS } from "@/lib/labels";
import { licensesQuery } from "@/lib/queries";
import { licenseState } from "@/lib/workspace";

export const Route = createFileRoute("/apps/$app/licenses")({
  validateSearch: z.object({ tab: z.enum(["licenses", "history"]).optional() }),
  loader: ({ context, params }) => context.queryClient.ensureQueryData(licensesQuery(params.app)),
  component: LicensesPage,
});

const statuses = { ...LICENSE_STATUS_LABELS, expired: "Đã hết hạn" };

function LicensesPage() {
  const { app } = Route.useParams();
  const { tab = "licenses" } = Route.useSearch();
  const permissions = useRead(app, "permissions", StudioPermissions);
  const review = !!permissions.data?.includes("review");
  const view = !!permissions.data?.includes("view");
  const { data: licenses } = useSuspenseQuery(licensesQuery(app));
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  return (
    <div className="space-y-6">
      <PageHeader
        title="License và credit"
        description="Cấp theo email, gia hạn gói hoặc ghi nhận đơn đã thanh toán ngoài hệ thống."
        actions={
          <>
            <GrantDialog app={app} />
            {review && (
              <>
                <GrantDialog app={app} mode="credit" />
                {view && <GrantDialog app={app} mode="sale" />}
              </>
            )}
          </>
        }
      />
      {permissions.isError && (
        <p role="alert">
          Không tải được quyền cấp credit.{" "}
          <button className="underline" onClick={() => void permissions.refetch()}>
            Thử lại
          </button>
        </p>
      )}
      {view && (
        <nav aria-label="Quản lý license" className="flex flex-wrap gap-1 border-b pb-3">
          {(["licenses", "history"] as const).map((key) => (
            <Button key={key} variant={key === tab ? "secondary" : "ghost"} asChild>
              <Link
                to="/apps/$app/licenses"
                params={{ app }}
                search={{ tab: key }}
                aria-current={tab === key ? "page" : undefined}
              >
                {key === "licenses" ? "License đã cấp" : "Lịch sử cấp và đơn chờ"}
              </Link>
            </Button>
          ))}
        </nav>
      )}
      {tab === "history" ? (
        view ? (
          <History key={app} app={app} review={review} />
        ) : (
          <p>{permissions.isPending ? "Đang tải…" : "Bạn cần quyền xem để tra cứu lịch sử cấp."}</p>
        )
      ) : (
        <Collection
          name="License"
          items={licenses}
          limit={200}
          placeholder="Tìm theo email hoặc gói"
          search={(license) => `${license.user.email} ${PLAN_LABELS[license.plan]}`}
          filter={{ options: statuses, value: licenseState }}
          empty="Chưa cấp license nào cho ứng dụng này."
          columns={[
            { label: "Người dùng", render: (license) => license.user.email },
            { label: "Gói", render: (license) => PLAN_LABELS[license.plan] },
            {
              label: "Hết hạn",
              render: (license) => (license.expiresAt ? formatDate(license.expiresAt) : "Không thời hạn"),
            },
            {
              label: "Trạng thái",
              render: (license) => {
                const status = licenseState(license);
                return <Status active={status === "active"}>{statuses[status]}</Status>;
              },
            },
            {
              label: "Thao tác",
              render: (license) => (
                <div className="flex flex-wrap gap-2 max-md:justify-end">
                  {view && (
                    <Button variant="outline" size="sm" asChild>
                      <Link
                        to="/apps/$app/reports"
                        params={{ app }}
                        search={{
                          tab: "users",
                          insight: { from: today.slice(0, 8) + "01", to: today, userId: license.user.id },
                        }}
                      >
                        Xem sử dụng
                      </Link>
                    </Button>
                  )}
                  <GrantDialog
                    app={app}
                    email={license.user.email}
                    trigger={
                      <Button variant="outline" size="sm">
                        {license.status === "revoked" ? "Mở lại" : "Sửa / Gia hạn"}
                      </Button>
                    }
                  />
                  {review && (
                    <GrantDialog
                      app={app}
                      email={license.user.email}
                      mode="credit"
                      trigger={
                        <Button variant="outline" size="sm">
                          Cấp credit
                        </Button>
                      }
                    />
                  )}
                  <RevokeLicense app={app} license={license} />
                </div>
              ),
            },
          ]}
        />
      )}
    </div>
  );
}
