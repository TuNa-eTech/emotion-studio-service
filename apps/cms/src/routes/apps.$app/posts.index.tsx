import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Collection, publicationFilter } from "@/components/collection";
import { AddPost } from "@/components/create";
import { PageHeader, StatusBadge } from "@/components/page";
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
  return (
    <div className="space-y-6">
      <PageHeader
        title="Bài viết"
        actions={<AddPost app={app} />}
        description="Bài đã công bố sẽ xuất hiện trên trang giới thiệu sau lần build tiếp theo."
      />
      <Collection
        name="Bài viết"
        items={posts}
        linked
        placeholder="Tìm theo tiêu đề, slug hoặc loại bài"
        search={(post) => `${post.title} ${post.slug} ${POST_KIND_LABELS[post.kind]}`}
        filter={publicationFilter}
        empty="Chưa có bài viết nào."
        columns={[
          {
            label: "Tiêu đề",
            render: ({ title, id }) => (
              <Link to="/apps/$app/posts/$id" params={{ app, id }}>
                {title}
              </Link>
            ),
          },
          { label: "Loại", render: (post) => POST_KIND_LABELS[post.kind] },
          { label: "Trạng thái", render: (post) => <StatusBadge status={post.status} /> },
          { label: "Cập nhật", render: (post) => formatDate(post.updatedAt) },
        ]}
      />
    </div>
  );
}
