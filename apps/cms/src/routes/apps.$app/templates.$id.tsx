import { SetTemplateVariant, Slug, Template, UpdateTemplate } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { FileUpload } from "@/components/file-upload";
import { Form, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { EmptyState } from "@/components/states";
import { remove, request } from "@/lib/api";
import { formatSize } from "@/lib/format";
import { templateQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/templates/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(templateQueries.detail(params.app, params.id)),
  component: TemplatePage,
});

const NewVariant = SetTemplateVariant.pick({ name: true }).extend({ slug: Slug });

function TemplatePage() {
  const { app, id } = Route.useParams();
  const { data: template } = useSuspenseQuery(templateQueries.detail(app, id));
  const [draft, setDraft] = useState<{ slug: string; name: string }>();
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const path = `/apps/${app}/templates/${id}`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: templateQueries.list(app).queryKey });
  const update = async (values: UpdateTemplate) => {
    await request(Template, "PATCH", path, values);
    await refresh();
  };
  const setVariant = async (slug: string, name: string, fileId: string) => {
    await request(Template, "PUT", `${path}/variants/${slug}`, { name, fileId });
    await refresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={template.name}
        meta={<StatusBadge status={template.status} />}
        actions={
          <>
            <DeleteButton
              what={`mẫu ${template.name}`}
              onDelete={async () => {
                await remove(path);
                await navigate({ to: "/apps/$app/templates", params: { app } });
                await refresh();
              }}
            />
            <PublishButton status={template.status} onChange={(status) => update({ status })} />
          </>
        }
      />
      <Section title="Ảnh xem trước">
        {template.preview ? (
          <img src={template.preview.url} alt={`Xem trước ${template.name}`} className="max-h-64 rounded-lg border" />
        ) : (
          <EmptyState>Chưa có ảnh xem trước.</EmptyState>
        )}
        <FileUpload
          app={app}
          accept="image/*"
          label={template.preview ? "Thay ảnh" : "Tải ảnh lên"}
          onUploaded={(file) => update({ previewFileId: file.id })}
        />
      </Section>
      <Section title="Biến thể">
        {template.variants.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {template.variants.map((variant) => (
              <li key={variant.slug} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{variant.name}</p>
                  <p className="text-sm break-all text-muted-foreground">
                    {variant.file.filename} · {formatSize(variant.file.size)}
                  </p>
                </div>
                <FileUpload
                  app={app}
                  label="Thay file"
                  onUploaded={(file) => setVariant(variant.slug, variant.name, file.id)}
                />
              </li>
            ))}
          </ul>
        )}
        {draft ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm">
              Chọn file cho biến thể <strong>{draft.name}</strong>
            </p>
            <FileUpload
              app={app}
              label="Tải file lên"
              onUploaded={async (file) => {
                await setVariant(draft.slug, draft.name, file.id);
                setDraft(undefined);
              }}
            />
          </div>
        ) : (
          <Form schema={NewVariant} submitLabel="Tiếp tục chọn file" onSubmit={async (values) => setDraft(values)}>
            <TextField name="name" label="Tên biến thể" placeholder="Mint" autoComplete="off" />
            <TextField name="slug" label="Slug" placeholder="mint" autoComplete="off" />
          </Form>
        )}
      </Section>
      <Section title="Thông tin">
        <Form
          schema={UpdateTemplate}
          submitLabel="Lưu"
          onSubmit={async (values) => {
            await update(values);
            toast.success("Đã lưu");
          }}
        >
          <TextField name="name" label="Tên" defaultValue={template.name} />
          <TextField name="category" label="Nhóm" defaultValue={template.category} />
          <TextAreaField name="description" label="Mô tả" rows={3} defaultValue={template.description} />
        </Form>
      </Section>
    </div>
  );
}
