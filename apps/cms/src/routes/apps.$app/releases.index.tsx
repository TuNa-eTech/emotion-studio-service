import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Collection, publicationFilter } from "@/components/collection";
import { AddRelease } from "@/components/create";
import { PageHeader, StatusBadge } from "@/components/page";
import { formatDate } from "@/lib/format";
import { CHANNEL_LABELS } from "@/lib/labels";
import { releaseQueries } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app/releases/")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(releaseQueries.list(params.app)),
  component: ReleasesPage,
});

function ReleasesPage() {
  const { app } = Route.useParams();
  const { data: releases } = useSuspenseQuery(releaseQueries.list(app));
  return (
    <div className="space-y-6">
      <PageHeader
        title="Bản phát hành"
        description="Quản lý phiên bản, file cài đặt và ghi chú phát hành."
        actions={<AddRelease app={app} />}
      />
      <Collection
        name="Bản phát hành"
        items={releases}
        limit={50}
        linked
        placeholder="Tìm theo phiên bản hoặc kênh"
        search={(release) => `${release.version} ${CHANNEL_LABELS[release.channel]}`}
        filter={publicationFilter}
        empty="Chưa có phiên bản nào. Tạo bản nháp để tải file cài đặt lên."
        columns={[
          {
            label: "Phiên bản",
            render: ({ version, id }) => (
              <Link to="/apps/$app/releases/$id" params={{ app, id }}>
                {version}
              </Link>
            ),
          },
          { label: "Kênh", render: (release) => CHANNEL_LABELS[release.channel] },
          { label: "File cài đặt", render: (release) => release.assets.length },
          { label: "Trạng thái", render: (release) => <StatusBadge status={release.status} /> },
          { label: "Ngày công bố", render: (release) => formatDate(release.publishedAt) },
        ]}
      />
    </div>
  );
}
