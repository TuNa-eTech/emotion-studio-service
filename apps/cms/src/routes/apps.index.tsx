import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Collection } from "@/components/collection";
import { AddApp } from "@/components/create";
import { PageHeader } from "@/components/page";
import { formatDate } from "@/lib/format";
import { appsQuery } from "@/lib/queries";

export const Route = createFileRoute("/apps/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(appsQuery),
  component: AppsPage,
});

function AppsPage() {
  const { data: apps } = useSuspenseQuery(appsQuery);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Ứng dụng"
        actions={<AddApp />}
        description="Chọn ứng dụng để quản lý nội dung và quyền sử dụng."
      />
      <Collection
        name="Ứng dụng"
        items={apps}
        linked
        placeholder="Tìm theo tên hoặc slug"
        search={(app) => `${app.name} ${app.slug}`}
        empty="Chưa có ứng dụng. Hãy tạo ứng dụng đầu tiên với slug emotion-studio."
        columns={[
          {
            label: "Tên ứng dụng",
            render: (app) => (
              <Link to="/" search={{ app: app.slug }}>
                {app.name}
                {app.tagline && <p className="mt-0.5 text-[13px] font-normal text-muted-foreground">{app.tagline}</p>}
              </Link>
            ),
          },
          { label: "Slug", render: (app) => <code className="text-[13px]">{app.slug}</code> },
          { label: "Ngày tạo", render: (app) => formatDate(app.createdAt) },
        ]}
      />
    </div>
  );
}
