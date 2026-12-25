import { Platform, Release, UpdateRelease } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { FileUpload } from "@/components/file-upload";
import { Form, TextAreaField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { remove, request } from "@/lib/api";
import { formatSize } from "@/lib/format";
import { PLATFORM_LABELS } from "@/lib/labels";
import { releaseQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/releases/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(releaseQueries.detail(params.app, params.id)),
  component: ReleasePage,
});

function ReleasePage() {
  const { app, id } = Route.useParams();
  const { data: release } = useSuspenseQuery(releaseQueries.detail(app, id));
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
        title={release.version}
        meta={<StatusBadge status={release.status} />}
        actions={
          <>
            {!locked && (
              <DeleteButton
                what={`phiên bản ${release.version}`}
                onDelete={async () => {
                  await remove(path);
                  await navigate({ to: "/apps/$app/releases", params: { app } });
                  await refresh();
                }}
              />
            )}
            <PublishButton status={release.status} onChange={(status) => update({ status })} />
          </>
        }
      />
      <Section title="File cài đặt">
        {locked && (
          <p className="text-sm text-muted-foreground">
            Phiên bản đã từng công bố nên không đổi file được. Cần sửa thì tạo phiên bản mới.
          </p>
        )}
        <ul className="divide-y rounded-lg border">
          {Platform.options.map((platform) => {
            const file = release.assets.find((asset) => asset.platform === platform)?.file;
            return (
              <li key={platform} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{PLATFORM_LABELS[platform]}</p>
                  {file ? (
                    <p className="text-sm break-all text-muted-foreground">
                      <a href={file.url} className="underline underline-offset-4">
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
      <Section title="Nội dung">
        <Form
          schema={UpdateRelease}
          submitLabel="Lưu"
          onSubmit={async (values) => {
            await update(values);
            toast.success("Đã lưu");
          }}
        >
          <TextAreaField
            name="changelog"
            label="Thay đổi"
            rows={10}
            defaultValue={release.changelog}
            hint="Viết bằng Markdown."
          />
        </Form>
      </Section>
    </div>
  );
}
