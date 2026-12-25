import { CreateTemplate, Template } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Form, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { EmptyState } from "@/components/states";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { request } from "@/lib/api";
import { templateQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/templates/")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(templateQueries.list(params.app)),
  component: TemplatesPage,
});

function TemplatesPage() {
  const { app } = Route.useParams();
  const { data: templates } = useSuspenseQuery(templateQueries.list(app));
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <PageHeader title="Mẫu" />
      {templates.length === 0 ? (
        <EmptyState>Chưa có mẫu nào trong catalog.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tên</TableHead>
              <TableHead>Nhóm</TableHead>
              <TableHead>Biến thể</TableHead>
              <TableHead>Trạng thái</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.map((template) => (
              <TableRow key={template.id}>
                <TableCell>
                  <Link
                    to="/apps/$app/templates/$id"
                    params={{ app, id: template.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {template.name}
                  </Link>
                </TableCell>
                <TableCell>{template.category}</TableCell>
                <TableCell>{template.variants.length}</TableCell>
                <TableCell>
                  <StatusBadge status={template.status} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Section title="Tạo mẫu">
        <Form
          schema={CreateTemplate}
          submitLabel="Tạo bản nháp"
          onSubmit={async (values) => {
            const template = await request(Template, "POST", `/apps/${app}/templates`, values);
            await queryClient.invalidateQueries({ queryKey: templateQueries.list(app).queryKey });
            await navigate({ to: "/apps/$app/templates/$id", params: { app, id: template.id } });
          }}
        >
          <TextField name="name" label="Tên" autoComplete="off" />
          <TextField name="slug" label="Slug" hint="App dùng để nhận ra mẫu, không đổi được sau khi tạo." />
          <TextField name="category" label="Nhóm" placeholder="Tiêu đề, phụ đề, chuyển cảnh…" />
          <TextAreaField name="description" label="Mô tả" rows={3} />
        </Form>
      </Section>
    </div>
  );
}
