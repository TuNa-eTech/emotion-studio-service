import { AgentTurns } from "@/components/ai/agent-turns";
import "@/components/ai/studio.css";
import { StudioPermissions } from "@app-hub/contracts";
import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { PageHeader } from "@/components/page";
import { Studio, Result, useRead } from "@/components/ai/shared";
import { Connections, Audit } from "@/components/ai/connections";
import { Settings } from "@/components/ai/settings";
import { Checklist } from "@/components/ai/setup";
import { Wallet, Jobs, Safety } from "@/components/ai/operations";

const tabs = {
  connections: "Kết nối",
  catalog: "Model và giá",
  agent: "Emotion",
  trial: "Trial",
  safety: "An toàn",
  wallet: "Ví credit",
  jobs: "Tác vụ",
  audit: "Nhật ký",
};
const search = z.object({
  tab: z.enum(tabsKeys()).optional(),
  /** Mở sẵn form thêm model cho kết nối này. */
  connection: z.string().max(100).optional().catch(""),
  intent: z.literal("add").optional().catch(undefined),
  // Chỉ đưa vị trí và phiên bản vào URL, không đưa tên tại nhà cung cấp.
  row: z.coerce.number().int().min(0).max(127).optional().catch(undefined),
  version: z.coerce.number().int().positive().optional().catch(undefined),
});
function tabsKeys() {
  return Object.keys(tabs) as (keyof typeof tabs)[];
}
export const Route = createFileRoute("/apps/$app/ai")({ validateSearch: search, component: Page });
function Page() {
  const { app } = Route.useParams();
  const { tab = "connections" } = Route.useSearch();
  const permissions = useRead(app, "permissions", StudioPermissions);
  return (
    <div className="studio-ai mx-auto max-w-6xl space-y-6 wrap-anywhere [&_h1]:min-w-0 [&_summary]:cursor-pointer [&_summary]:py-3 [&_summary]:font-medium [&_summary:focus-visible]:outline-2 [&_button]:max-w-full [&_button]:whitespace-normal">
      <PageHeader title="Dịch vụ AI" description={app} />
      <Result query={permissions}>
        {(roles) =>
          !roles.includes("view") ? (
            <p role="alert">Bạn chưa có quyền xem dịch vụ AI của ứng dụng này.</p>
          ) : (
            <Studio value={{ app, roles }}>
              <nav aria-label="Dịch vụ AI" className="flex flex-wrap gap-1 border-b pb-3">
                {tabsKeys().map((key) => (
                  <Link
                    key={key}
                    to="/apps/$app/ai"
                    params={{ app }}
                    search={{ tab: key }}
                    aria-current={key === tab ? "page" : undefined}
                    className={
                      "rounded-lg px-3 py-2.5 font-medium focus-visible:outline-2 " +
                      (key === tab ? "bg-accent text-accent-foreground" : "hover:bg-muted")
                    }
                  >
                    {tabs[key]}
                  </Link>
                ))}
              </nav>
              {(tab === "connections" || tab === "catalog" || tab === "safety") && <Checklist />}
              {roles.length === 1 && <p>Chế độ chỉ xem</p>}
              {tab === "connections" ? (
                <Connections />
              ) : tab === "agent" || tab === "trial" || tab === "catalog" ? (
                <Settings key={tab} scope={tab} />
              ) : tab === "wallet" ? (
                <Wallet />
              ) : tab === "jobs" ? (
                <>
                  <Jobs />
                  <AgentTurns />
                </>
              ) : tab === "safety" ? (
                <Safety />
              ) : (
                <Audit />
              )}
            </Studio>
          )
        }
      </Result>
    </div>
  );
}
