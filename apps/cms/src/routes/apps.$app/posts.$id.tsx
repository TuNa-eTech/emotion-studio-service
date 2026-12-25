import { Post, UpdatePost } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { DeleteButton, PublishButton } from "@/components/actions";
import { Form, TextAreaField, TextField } from "@/components/form";
import { PageHeader, StatusBadge } from "@/components/page";
import { remove, request } from "@/lib/api";
import { postQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/posts/$id")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(postQueries.detail(params.app, params.id)),
  component: PostPage,
});

function PostPage() {
  const { app, id } = Route.useParams();
  const { data: post } = useSuspenseQuery(postQueries.detail(app, id));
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
        meta={<StatusBadge status={post.status} />}
        actions={
          <>
            <DeleteButton
              what={`bài "${post.title}"`}
              onDelete={async () => {
                await remove(path);
                await navigate({ to: "/apps/$app/posts", params: { app } });
                await refresh();
              }}
            />
            <PublishButton status={post.status} onChange={(status) => update({ status })} />
          </>
        }
      />
      <Form
        schema={UpdatePost}
        submitLabel="Lưu"
        onSubmit={async (values) => {
          await update(values);
          toast.success("Đã lưu");
        }}
      >
        <TextField name="title" label="Tiêu đề" defaultValue={post.title} />
        <TextField name="slug" label="Slug" defaultValue={post.slug} hint="Đổi slug sẽ làm hỏng link cũ." />
        <TextField name="excerpt" label="Tóm tắt" defaultValue={post.excerpt} />
        <TextAreaField name="body" label="Nội dung" rows={18} defaultValue={post.body} hint="Viết bằng Markdown." />
      </Form>
    </div>
  );
}
