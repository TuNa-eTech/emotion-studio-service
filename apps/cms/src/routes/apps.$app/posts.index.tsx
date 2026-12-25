import { CreatePost, Post } from "@app-hub/contracts";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Form, SelectField, TextAreaField, TextField } from "@/components/form";
import { PageHeader, Section, StatusBadge } from "@/components/page";
import { EmptyState } from "@/components/states";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { POST_KIND_LABELS } from "@/lib/labels";
import { postQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/posts/")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(postQueries.list(params.app)),
  component: PostsPage,
});

function PostsPage() {
  const { app } = Route.useParams();
  const { data: posts } = useSuspenseQuery(postQueries.list(app));
  const queryClient = useQueryClient();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <PageHeader title="Bài viết" />
      <p className="text-sm text-muted-foreground">
        Landing là trang tĩnh: bài công bố ở đây sẽ hiện ra sau lần build landing kế tiếp.
      </p>
      {posts.length === 0 ? (
        <EmptyState>Chưa có bài viết nào.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tiêu đề</TableHead>
              <TableHead>Loại</TableHead>
              <TableHead>Trạng thái</TableHead>
              <TableHead>Sửa lúc</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {posts.map((post) => (
              <TableRow key={post.id}>
                <TableCell className="whitespace-normal">
                  <Link
                    to="/apps/$app/posts/$id"
                    params={{ app, id: post.id }}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {post.title}
                  </Link>
                </TableCell>
                <TableCell>{POST_KIND_LABELS[post.kind]}</TableCell>
                <TableCell>
                  <StatusBadge status={post.status} />
                </TableCell>
                <TableCell>{formatDate(post.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Section title="Viết bài mới">
        <Form
          schema={CreatePost}
          submitLabel="Tạo bản nháp"
          onSubmit={async (values) => {
            const post = await request(Post, "POST", `/apps/${app}/posts`, values);
            await queryClient.invalidateQueries({ queryKey: postQueries.list(app).queryKey });
            await navigate({ to: "/apps/$app/posts/$id", params: { app, id: post.id } });
          }}
        >
          <SelectField name="kind" label="Loại" options={POST_KIND_LABELS} />
          <TextField name="title" label="Tiêu đề" autoComplete="off" />
          <TextField name="slug" label="Slug" hint="Phần cuối của đường dẫn, ví dụ ra-mat-ban-1-0." />
          <TextField name="excerpt" label="Tóm tắt" />
          <TextAreaField name="body" label="Nội dung" rows={12} hint="Viết bằng Markdown." />
        </Form>
      </Section>
    </div>
  );
}
