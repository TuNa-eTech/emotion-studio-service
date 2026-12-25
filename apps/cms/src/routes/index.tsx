import { App, CreateApp } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Form, TextField } from "@/components/form";
import { PageHeader, Section } from "@/components/page";
import { EmptyState } from "@/components/states";
import { request } from "@/lib/api";
import { appsQuery } from "@/lib/queries";

export const Route = createFileRoute("/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(appsQuery),
  component: AppsPage,
});

function AppsPage() {
  const { data: apps } = useSuspenseQuery(appsQuery);
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <PageHeader title="Ứng dụng" />
      {apps.length === 0 ? (
        <EmptyState>Chưa có ứng dụng nào. Tạo app đầu tiên với slug emotion-studio.</EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {apps.map((app) => (
            <li key={app.id}>
              <Link to="/apps/$app/releases" params={{ app: app.slug }} className="block px-4 py-3 hover:bg-muted">
                <span className="font-medium">{app.name}</span>
                <span className="block text-sm text-muted-foreground">{app.tagline || app.slug}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Section title="Thêm ứng dụng">
        <Form
          schema={CreateApp}
          submitLabel="Tạo ứng dụng"
          onSubmit={async (values) => {
            const app = await request(App, "POST", "/apps", values);
            await queryClient.invalidateQueries({ queryKey: appsQuery.queryKey });
            await navigate({ to: "/apps/$app/releases", params: { app: app.slug } });
          }}
        >
          <TextField name="name" label="Tên" autoComplete="off" />
          <TextField name="slug" label="Slug" hint="Nằm trong đường dẫn API, không đổi được sau khi tạo." />
          <TextField name="tagline" label="Mô tả ngắn" />
        </Form>
      </Section>
    </div>
  );
}
