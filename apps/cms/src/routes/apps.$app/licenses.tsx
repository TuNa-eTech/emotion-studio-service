import { CreateLicense, License, type UpdateLicense } from "@app-hub/contracts";
import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { z } from "zod";
import { Form, SelectField, TextField } from "@/components/form";
import { PageHeader, Section } from "@/components/page";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { LICENSE_STATUS_LABELS, PLAN_LABELS } from "@/lib/labels";
import { licensesQuery } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/licenses")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(licensesQuery(params.app)),
  component: LicensesPage,
});

/** Ô ngày trả "2027-01-31"; license có hiệu lực hết ngày đó theo giờ của người cấp. */
const LicenseForm = CreateLicense.extend({
  expiresAt: z
    .union([z.literal(""), z.iso.date()])
    .transform((day) => (day ? new Date(`${day}T23:59:59`).toISOString() : null)),
});

function LicensesPage() {
  const { app } = Route.useParams();
  const { data: licenses } = useSuspenseQuery(licensesQuery(app));
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: licensesQuery(app).queryKey });
  const change = useMutation({
    mutationFn: ({ id, ...values }: UpdateLicense & { id: string }) =>
      request(License, "PATCH", `/apps/${app}/licenses/${id}`, values),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  return (
    <div className="space-y-6">
      <PageHeader title="License" />
      {licenses.length === 0 ? (
        <EmptyState>Chưa cấp license nào.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Người dùng</TableHead>
              <TableHead>Gói</TableHead>
              <TableHead>Hết hạn</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead>
                <span className="sr-only">Thao tác</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {licenses.map((license) => {
              const next = license.status === "active" ? "revoked" : "active";
              return (
                <TableRow key={license.id}>
                  <TableCell>{license.user.email}</TableCell>
                  <TableCell>{PLAN_LABELS[license.plan]}</TableCell>
                  <TableCell>{license.expiresAt ? formatDate(license.expiresAt) : "Không thời hạn"}</TableCell>
                  <TableCell>{LICENSE_STATUS_LABELS[license.status]}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={change.isPending}
                      onClick={() => change.mutate({ id: license.id, status: next })}
                    >
                      {next === "revoked" ? "Thu hồi" : "Mở lại"}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <Section title="Cấp license">
        <Form
          schema={LicenseForm}
          submitLabel="Cấp license"
          resetOnSuccess
          onSubmit={async (values) => {
            await request(License, "POST", `/apps/${app}/licenses`, values);
            await refresh();
            toast.success("Đã cấp license");
          }}
        >
          <TextField name="email" label="Email" type="email" hint="Người này phải từng đăng nhập từ app." />
          <SelectField name="plan" label="Gói" options={PLAN_LABELS} />
          <TextField name="expiresAt" label="Hết hạn" type="date" hint="Bỏ trống nếu không thời hạn." />
        </Form>
      </Section>
    </div>
  );
}
