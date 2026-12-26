import { createFileRoute } from "@tanstack/react-router";
import { Billing } from "@/components/billing";

export const Route = createFileRoute("/apps/$app/billing")({
  component: BillingPage,
});
function BillingPage() {
  const { app } = Route.useParams();
  return <Billing key={app} app={app} />;
}
