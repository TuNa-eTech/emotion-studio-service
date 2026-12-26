import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, lazyRouteComponent } from "@tanstack/react-router";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  validateSearch: (search): { app?: string } => (typeof search.app === "string" ? { app: search.app } : {}),
  component: lazyRouteComponent(() => import("@/components/workspace"), "Workspace"),
});
