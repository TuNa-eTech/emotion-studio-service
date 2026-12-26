import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Collection, publicationFilter } from "@/components/collection";
import { AddTemplate } from "@/components/create";
import { PageHeader, StatusBadge } from "@/components/page";
import { formatDate } from "@/lib/format";
import { templateQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/templates/")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(templateQueries.list(params.app)),
  component: TemplatesPage,
});

function TemplatesPage() {
  const { app } = Route.useParams();
  const { data: templates } = useSuspenseQuery(templateQueries.list(app));
  return (
    <div className="space-y-6">
      <PageHeader
        title="Mẫu"
        description="Quản lý ảnh xem trước và các biến thể của mẫu."
        actions={<AddTemplate app={app} />}
      />
      <Collection
        name="Mẫu"
        items={templates}
        linked
        placeholder="Tìm theo tên, slug hoặc nhóm"
        search={(template) => `${template.name} ${template.slug} ${template.category}`}
        filter={publicationFilter}
        empty="Chưa có mẫu nào trong thư viện."
        columns={[
          {
            label: "Tên mẫu",
            render: ({ name, preview, id }) => (
              <Link to="/apps/$app/templates/$id" params={{ app, id }} className="flex items-center gap-3">
                {preview && (
                  <img
                    className="h-10 w-16 shrink-0 rounded-md border object-cover"
                    loading="lazy"
                    src={preview.url}
                    alt=""
                  />
                )}
                <span>{name}</span>
              </Link>
            ),
          },
          { label: "Nhóm", render: (template) => template.category },
          { label: "Biến thể", render: (template) => template.variants.length },
          { label: "Trạng thái", render: (template) => <StatusBadge status={template.status} /> },
          { label: "Cập nhật", render: (template) => formatDate(template.updatedAt) },
        ]}
      />
    </div>
  );
}
