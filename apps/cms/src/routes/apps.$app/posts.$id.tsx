import { Post, UpdatePost } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FilePenLine } from "lucide-react";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { useEditor, Form, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { remove, request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { POST_KIND_LABELS } from "@/lib/labels";
import { postQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/posts/$id")({
  remountDeps: ({ params }) => params.id,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(postQueries.detail(params.app, params.id)),
  component: PostPage,
});

function PostPage() {
  const { app, id } = Route.useParams();
  const { data: post } = useSuspenseQuery(postQueries.detail(app, id));
  const editor = useEditor();
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  const path = `/apps/${app}/posts/${id}`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: postQueries.list(app).queryKey });
  const update = async (values: UpdatePost) => {
    await request(Post, "PATCH", path, values);
    await refresh();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title={post.title}
        description={
          editor.dirty
            ? "Lưu thay đổi trước khi cập nhật trạng thái bài viết."
            : `${POST_KIND_LABELS[post.kind]} · Cập nhật lúc ${formatDate(post.updatedAt)}`
        }
        meta={<StatusBadge status={post.status} />}
        actions={
          <>
            <DeleteButton
              what={`bài "${post.title}"`}
              onDelete={async () => {
                await remove(path);
                await navigate({ ignoreBlocker: true, to: "/apps/$app/posts", params: { app } });
                await refresh();
              }}
            />
            <PublishButton disabled={editor.dirty} status={post.status} onChange={(status) => update({ status })} />
          </>
        }
      />
      <Section title="Chỉnh sửa bài viết" icon={FilePenLine}>
        <Form
          schema={UpdatePost}
          editor={editor}
          submitLabel="Lưu thay đổi"
          onSubmit={async (values) => {
            await update(values);
            toast.success("Đã lưu");
          }}
        >
          <div className="grid gap-5 md:grid-cols-2">
            <TextField name="title" label="Tiêu đề" defaultValue={post.title} />
            <TextField name="slug" label="Slug" defaultValue={post.slug} hint="Đổi slug sẽ làm hỏng liên kết cũ." />
          </div>
          <TextField name="excerpt" label="Tóm tắt" defaultValue={post.excerpt} />
          <TextAreaField name="body" label="Nội dung" rows={12} defaultValue={post.body} hint="Viết bằng Markdown." />
        </Form>
      </Section>
    </div>
  );
}
