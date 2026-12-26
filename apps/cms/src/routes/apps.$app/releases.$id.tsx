import { Platform, Release, UpdateRelease } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FilePenLine, HardDrive, LockKeyhole, Monitor } from "lucide-react";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { FileUpload } from "@/components/file-upload";
import { useEditor, Form, TextAreaField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { remove, request } from "@/lib/api";
import { formatSize } from "@/lib/format";
import { CHANNEL_LABELS, PLATFORM_LABELS } from "@/lib/labels";
import { releaseQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/releases/$id")({
  remountDeps: ({ params }) => params.id,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(releaseQueries.detail(params.app, params.id)),
  component: ReleasePage,
});

function ReleasePage() {
  const { app, id } = Route.useParams();
  const { data: release } = useSuspenseQuery(releaseQueries.detail(app, id));
  const editor = useEditor();
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const path = `/apps/${app}/releases/${id}`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: releaseQueries.list(app).queryKey });
  const update = async (values: UpdateRelease) => {
    await request(Release, "PATCH", path, values);
    await refresh();
  };
  // Đã từng công bố thì file bị khóa: máy người dùng đã đối chiếu SHA-256 theo số phiên bản.
  const locked = release.publishedAt !== null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Phiên bản ${release.version}`}
        description={
          editor.dirty
            ? "Lưu thay đổi trước khi cập nhật trạng thái phiên bản."
            : `Kênh ${CHANNEL_LABELS[release.channel]} · ${release.assets.length} file cài đặt`
        }
        meta={<StatusBadge status={release.status} />}
        actions={
          <>
            {!locked && (
              <DeleteButton
                what={`phiên bản ${release.version}`}
                onDelete={async () => {
                  await remove(path);
                  await navigate({ ignoreBlocker: true, to: "/apps/$app/releases", params: { app } });
                  await refresh();
                }}
              />
            )}
            <PublishButton
              disabled={editor.dirty || !release.assets.length}
              status={release.status}
              onChange={(status) => update({ status })}
            />
          </>
        }
      />
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section title="File cài đặt" icon={HardDrive}>
          {locked ? (
            <p className="flex items-start gap-2 rounded-lg bg-muted p-3 text-[13px] text-subtle">
              <LockKeyhole className="mt-0.5 size-4" />
              Phiên bản đã từng công bố nên file đã bị khóa. Hãy tạo phiên bản mới nếu cần thay file.
            </p>
          ) : (
            <p className="text-muted-foreground">
              Tải lên ít nhất một file để công bố. Sau khi công bố, bạn không thể đổi file hoặc xóa phiên bản.
            </p>
          )}
          <ul className="divide-y">
            {Platform.options.map((platform) => {
              const file = release.assets.find((asset) => asset.platform === platform)?.file;
              return (
                <li key={platform} className="flex flex-wrap items-center gap-3 py-3.5">
                  <Monitor className="hidden size-5 text-muted-foreground sm:block" />
                  <div className="min-w-0 flex-1 basis-36">
                    <p className="text-sm font-medium">{PLATFORM_LABELS[platform]}</p>
                    {file ? (
                      <p className="mt-1 text-[13px] text-muted-foreground">
                        <a href={file.url} className="text-accent-foreground underline underline-offset-4">
                          {file.filename}
                        </a>{" "}
                        · {formatSize(file.size)} · SHA-256 <code>{file.sha256.slice(0, 12)}…</code>
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">Chưa có file</p>
                    )}
                  </div>
                  {!locked && (
                    <FileUpload
                      app={app}
                      context={PLATFORM_LABELS[platform]}
                      label={file ? "Thay file" : "Tải file lên"}
                      onUploaded={async ({ id: fileId }) => {
                        await request(Release, "PUT", `${path}/assets/${platform}`, { fileId });
                        await refresh();
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </Section>
        <Section title="Ghi chú phát hành" icon={FilePenLine}>
          <Form
            schema={UpdateRelease}
            editor={editor}
            submitLabel="Lưu thay đổi"
            onSubmit={async (values) => {
              await update(values);
              toast.success("Đã lưu");
            }}
          >
            <TextAreaField
              name="changelog"
              label="Thay đổi"
              rows={12}
              defaultValue={release.changelog}
              hint="Viết bằng Markdown."
            />
          </Form>
        </Section>
      </div>
    </div>
  );
}
