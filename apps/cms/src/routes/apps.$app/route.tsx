import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { appQuery } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(appQuery(params.app)),
  component: AppLayout,
});

const tabClass =
  "-mb-px border-b-2 border-transparent px-1 py-2 text-muted-foreground hover:text-foreground [&.active]:border-foreground [&.active]:text-foreground";

function AppLayout() {
  const params = Route.useParams();
  const { data: app } = useSuspenseQuery(appQuery(params.app));
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{app.name}</p>
      <nav aria-label={app.name} className="flex flex-wrap gap-5 border-b text-sm">
        <Link to="/apps/$app/releases" params={params} className={tabClass}>
          Bản phát hành
        </Link>
        <Link to="/apps/$app/templates" params={params} className={tabClass}>
          Mẫu
        </Link>
        <Link to="/apps/$app/posts" params={params} className={tabClass}>
          Bài viết
        </Link>
        <Link to="/apps/$app/licenses" params={params} className={tabClass}>
          License
        </Link>
      </nav>
      <Outlet />
    </div>
  );
}
