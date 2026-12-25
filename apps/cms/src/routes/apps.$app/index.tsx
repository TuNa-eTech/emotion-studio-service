import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/apps/$app/")({
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/apps/$app/releases", params });
  },
});
