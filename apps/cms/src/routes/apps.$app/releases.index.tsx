import { CreateRelease, Release } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Form, SelectField, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { EmptyState } from "@/components/states";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { CHANNEL_LABELS } from "@/lib/labels";
import { releaseQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/releases/")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(releaseQueries.list(params.app)),
  component: ReleasesPage,
});

function ReleasesPage() {
  const { app } = Route.useParams();
  const { data: releases } = useSuspenseQuery(releaseQueries.list(app));
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <PageHeader title="Bản phát hành" />
      {releases.length === 0 ? (
        <EmptyState>Chưa có phiên bản nào. Tạo bản nháp bên dưới rồi tải file cài đặt lên.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Phiên bản</TableHead>
              <TableHead>Kênh</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead>Công bố lúc</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {releases.map((release) => (
              <TableRow key={release.id}>
                <TableCell>
                  <Link
                    to="/apps/$app/releases/$id"
                    params={{ app, id: release.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {release.version}
                  </Link>
                </TableCell>
                <TableCell>{CHANNEL_LABELS[release.channel]}</TableCell>
                <TableCell>
                  <StatusBadge status={release.status} />
                </TableCell>
                <TableCell>{formatDate(release.publishedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Section title="Tạo phiên bản">
        <Form
          schema={CreateRelease}
          submitLabel="Tạo bản nháp"
          onSubmit={async (values) => {
            const release = await request(Release, "POST", `/apps/${app}/releases`, values);
            await queryClient.invalidateQueries({ queryKey: releaseQueries.list(app).queryKey });
            await navigate({ to: "/apps/$app/releases/$id", params: { app, id: release.id } });
          }}
        >
          <TextField name="version" label="Phiên bản" placeholder="1.2.0" autoComplete="off" />
          <SelectField name="channel" label="Kênh" options={CHANNEL_LABELS} />
          <TextAreaField name="changelog" label="Thay đổi" rows={6} hint="Viết bằng Markdown." />
        </Form>
      </Section>
    </div>
  );
}
