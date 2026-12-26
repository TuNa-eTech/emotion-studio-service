import { License, type UpdateLicense } from "@app-hub/contracts";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/actions";
import { Collection } from "@/components/collection";
import { AddLicense } from "@/components/create";
import { PageHeader, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { LICENSE_STATUS_LABELS, PLAN_LABELS } from "@/lib/labels";
import { licensesQuery } from "@/lib/queries";
import { licenseState } from "@/lib/workspace";

export const Route = createFileRoute("/apps/$app/licenses")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(licensesQuery(params.app)),
  component: LicensesPage,
});

const statuses = { ...LICENSE_STATUS_LABELS, expired: "Đã hết hạn" };

function LicensesPage() {
  const { app } = Route.useParams();
  const { data: licenses } = useSuspenseQuery(licensesQuery(app));
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: ({ id, ...values }: UpdateLicense & { id: string }) =>
      request(License, "PATCH", `/apps/${app}/licenses/${id}`, values),
    onSuccess: async (license) => {
      await queryClient.invalidateQueries({ queryKey: licensesQuery(app).queryKey });
      toast.success(license.status === "revoked" ? "Đã thu hồi license" : "Đã mở lại license");
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <div className="space-y-6">
      <PageHeader
        title="License"
        description="Quản lý gói và thời hạn sử dụng của từng tài khoản."
        actions={<AddLicense app={app} />}
      />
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
            render: ({ id, user, status }) =>
              status === "active" ? (
                <ConfirmAction
                  title="Thu hồi license?"
                  description={`${user.email} sẽ mất quyền dùng ứng dụng theo license này.`}
                  label="Thu hồi"
                  disabled={change.isPending}
                  onConfirm={() => change.mutate({ id, status: "revoked" })}
                />
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ id, status: "active" })}
                >
                  Mở lại
                </Button>
              ),
          },
        ]}
      />
    </div>
  );
}
