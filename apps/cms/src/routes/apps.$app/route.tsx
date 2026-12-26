import { createFileRoute, Outlet } from "@tanstack/react-router";
import { appQuery } from "@/lib/queries";

export const Route = createFileRoute("/apps/$app")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(appQuery(params.app)),
  component: AppLayout,
});

function AppLayout() {
  const { app } = Route.useParams();
  return <Outlet key={app} />;
}
