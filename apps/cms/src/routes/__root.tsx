import type { QueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { meQuery } from "@/lib/queries";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({ component: Layout });

const linkClass = "text-muted-foreground hover:text-foreground [&.active]:font-medium [&.active]:text-foreground";

function Layout() {
  const { data: me } = useQuery(meQuery);
  return (
    <div className="mx-auto max-w-5xl px-4 pb-16">
      <nav aria-label="Chính" className="flex flex-wrap items-center gap-x-6 gap-y-2 py-4 text-sm">
        <Link to="/" className={linkClass} activeOptions={{ exact: true }}>
          Ứng dụng
        </Link>
        <Link to="/users" className={linkClass}>
          Người dùng
        </Link>
        <span className="ml-auto text-muted-foreground">{me?.email}</span>
      </nav>
      <main className="pt-4">
        <Outlet />
      </main>
    </div>
  );
}
