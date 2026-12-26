import { SetTemplateVariant, Slug, Template, UpdateTemplate } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ImageIcon, Layers, Settings2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { FileUpload } from "@/components/file-upload";
import { useEditor, Form, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { Button } from "@/components/ui/button";
import { remove, request } from "@/lib/api";
import { formatSize } from "@/lib/format";
import { templateQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/templates/$id")({
  remountDeps: ({ params }) => params.id,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(templateQueries.detail(params.app, params.id)),
  component: TemplatePage,
});

const NewVariant = SetTemplateVariant.pick({ name: true }).extend({ slug: Slug });

function TemplatePage() {
  const { app, id } = Route.useParams();
  const { data: template } = useSuspenseQuery(templateQueries.detail(app, id));
  const [draft, setDraft] = useState<{ slug: string; name: string }>();
  const editor = useEditor();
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
        description={
          editor.dirty ? "Lưu thay đổi trước khi cập nhật trạng thái mẫu." : `${template.category} · ${template.slug}`
        }
        meta={<StatusBadge status={template.status} />}
        actions={
          <>
            <DeleteButton
              what={`mẫu ${template.name}`}
              onDelete={async () => {
                await remove(path);
                await navigate({ ignoreBlocker: true, to: "/apps/$app/templates", params: { app } });
                await refresh();
              }}
            />
            <PublishButton
              disabled={editor.dirty || !template.variants.length}
              status={template.status}
              onChange={(status) => update({ status })}
            />
          </>
        }
      />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <div className="grid min-w-0 gap-5">
          <Section title="Ảnh xem trước" icon={ImageIcon}>
            <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-lg border border-dashed bg-background p-4">
              {template.preview ? (
                <img
                  src={template.preview.url}
                  alt={`Xem trước ${template.name}`}
                  className="max-h-64 rounded-lg border"
                />
              ) : (
                <p className="text-muted-foreground">Chưa có ảnh xem trước.</p>
              )}
              <FileUpload
                app={app}
                accept="image/*"
                label={template.preview ? "Thay ảnh" : "Tải ảnh lên"}
                onUploaded={(file) => update({ previewFileId: file.id })}
              />
            </div>
          </Section>
          <Section title="Biến thể" icon={Layers}>
            {!template.variants.length && (
              <p className="text-muted-foreground">Thêm ít nhất một biến thể để công bố mẫu.</p>
            )}
            {template.variants.length > 0 && (
              <ul className="divide-y">
                {template.variants.map((variant) => (
                  <li key={variant.slug} className="flex flex-wrap items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 basis-32">
                      <p className="text-sm font-medium">{variant.name}</p>
                      <p className="text-sm break-all text-muted-foreground">
                        {variant.file.filename} · {formatSize(variant.file.size)}
                      </p>
                    </div>
                    <FileUpload
                      app={app}
                      context={variant.name}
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
                <Button type="button" variant="outline" onClick={() => setDraft(undefined)}>
                  Hủy
                </Button>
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
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField name="name" label="Tên biến thể" placeholder="Mint" autoComplete="off" />
                  <TextField name="slug" label="Slug" placeholder="mint" autoComplete="off" />
                </div>
              </Form>
            )}
          </Section>
        </div>
        <Section title="Thông tin mẫu" icon={Settings2}>
          <Form
            schema={UpdateTemplate}
            editor={editor}
            submitLabel="Lưu thay đổi"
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
    </div>
  );
}
