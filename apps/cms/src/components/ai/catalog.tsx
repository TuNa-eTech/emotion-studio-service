import {
  type Connection,
  mappingKey,
  type ModelApproval,
  type StudioCatalog,
  type StudioModel,
  vndToMicros,
} from "@app-hub/contracts";
import { Link, useSearch } from "@tanstack/react-router";
import { useContext, useState, useEffect } from "react";
import { Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { AddModel } from "./add-model";
import { AudienceEditor } from "./audience";
import { Approval, ModelFields, overlaps, problems } from "./model-fields";
import { Formula, Optional, Preview, priceSummary } from "./price";
import { isApproved, operations, useAgent, useApprovals, useConnections } from "./setup";
import { TrialRun } from "./trial-run";
import { Check, grid, Num, Result, row, Studio } from "./shared";

function Row({
  index,
  catalog,
  accounts,
  approvals,
  edit,
  open,
  set,
  setRate,
}: {
  index: number;
  catalog: StudioCatalog;
  accounts: Connection[];
  approvals: ModelApproval[];
  edit: boolean;
  open: boolean;
  set: (models: StudioModel[]) => void;
  setRate: (rate: number | undefined) => void;
}) {
  const m = catalog.models[index]!;
  const account = accounts.find((a) => a.id === m.providerAccountId);
  const approved = account?.provider === "simulated" || isApproved(approvals, m);
  const wrong = problems(m, catalog.models, account);
  const patch = (changes: Partial<StudioModel>) => {
    const next = { ...m, ...changes };
    set(
      catalog.models.map((x, j) =>
        j === index ? next : changes.isDefault && x.isDefault && overlaps(x, next) ? { ...x, isDefault: false } : x,
      ),
    );
  };
  return (
    <details id={"catalog-model-" + index} open={open} className="border-t">
      <summary>
        <span className="mr-3">
          {operations[m.capability]}: <span className="font-mono text-sm">{m.model || "chưa đặt tên"}</span>
        </span>
        <span className="mr-3 text-sm font-normal text-muted-foreground">
          {[account?.label ?? "Không còn kết nối", m.quality, priceSummary(m.price), m.isDefault && "Mặc định"]
            .filter(Boolean)
            .join(", ")}
        </span>
        <span className="inline-flex flex-wrap gap-2 align-middle">
          <Status active={m.enabled}>{m.enabled ? "Bật" : "Tắt"}</Status>
          {!approved && <Status active={false}>Chưa duyệt</Status>}
          {wrong.length > 0 && <Status active={false}>Cần sửa</Status>}
        </span>
      </summary>
      <div className="space-y-6 pb-6">
        {wrong.length > 0 && (
          <ul role="status" className="list-disc space-y-1 pl-5 text-destructive">
            {wrong.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        )}
        <fieldset disabled={!edit} className="min-w-0 space-y-6">
          <div className={row}>
            <Check title="Bật model này" value={m.enabled} set={(enabled) => patch({ enabled })} />
            <Check title="Mặc định cho mục đích này" value={m.isDefault} set={(isDefault) => patch({ isDefault })} />
          </div>
          <ModelFields key={m.capability} m={m} catalog={catalog} accounts={accounts} patch={patch} setRate={setRate} />
        </fieldset>
        <Preview
          key={JSON.stringify([m, catalog.creditsPerUsd, catalog.formula, catalog.providerRefunds])}
          catalog={catalog}
          index={index}
        />
        <TrialRun
          key={JSON.stringify([
            m.providerAccountId,
            m.model,
            m.capability,
            m.mapping,
            m.aspectRatios,
            m.resolutions,
            m.durationsMs,
          ])}
          m={m}
          account={account}
          patch={edit ? patch : undefined}
        />
        <Approval
          key={approved + m.model + m.capability + mappingKey(m.mapping)}
          m={m}
          account={account}
          approved={approved}
        />
        {edit && (
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              if (confirm("Xóa model này khỏi bản nháp?")) set(catalog.models.filter((_, j) => j !== index));
            }}
          >
            Xóa model
          </Button>
        )}
      </div>
    </details>
  );
}

export function Catalog({
  v,
  set,
  edit,
  target,
}: {
  target?: number;
  edit: boolean;
  v: StudioCatalog;
  set: (v: StudioCatalog) => void;
}) {
  const { app, roles } = useContext(Studio);
  const { connection, intent } = useSearch({ from: "/apps/$app/ai" });
  const connections = useConnections(app);
  const agent = useAgent(app);
  const current = agent.data?.published?.settings;
  const running =
    current?.scope === "agent" && current.value.enabled ? current.value.models.filter((m) => m.enabled).length : 0;
  const approvals = useApprovals(app);
  const loaded = !!connections.data && !!approvals.data;
  useEffect(() => {
    if (target !== undefined && loaded)
      document.querySelector<HTMLElement>("#catalog-model-" + target + " > summary")?.focus();
  }, [target, loaded]);
  const [adding, setAdding] = useState(connection !== undefined || intent === "add" || !v.models.length);
  const [preferred, remember] = useState(connection);
  const [added, setAdded] = useState<number>();
  const patch = (p: Partial<StudioCatalog>) => set({ ...v, ...p });
  /** Đổi tỷ giá thì tính lại mọi giá vốn đã nhập bằng VND. Bỏ tỷ giá thì giữ số USD đang có. */
  const setRate = (vndPerUsd: number | undefined) =>
    patch({
      vndPerUsd,
      models: v.models.map((m) => {
        const { costVnd, ...price } = m.price;
        if (costVnd === undefined) return m;
        return { ...m, price: vndPerUsd ? { ...price, costVnd, costMicros: vndToMicros(costVnd, vndPerUsd) } : price };
      }),
    });
  return (
    <Result query={connections}>
      {(accounts) => (
        <Result query={approvals}>
          {(approved) => (
            <>
              <div className="space-y-4">
                <p className="rounded-lg bg-muted p-3">
                  AI viết code / Chat ·{" "}
                  {agent.isError ? "Chưa tải được" : !agent.data ? "Đang tải…" : running + " model đang bật"}
                  {agent.data?.draft && " · Có bản nháp"} ·{" "}
                  <Link
                    className="underline underline-offset-4"
                    to="/apps/$app/ai"
                    params={{ app }}
                    search={{ tab: "agent" }}
                  >
                    Quản lý tại Emotion
                  </Link>
                </p>
                <h3 className="section-title">Model media</h3>
                {!v.models.length && (
                  <p className="text-muted-foreground">
                    Chưa có model. Mỗi model gồm một mục đích, một kết nối, cách gọi, các lựa chọn cho người dùng và
                    giá.
                  </p>
                )}
                {v.models.map((_, i) => (
                  <Row
                    key={i}
                    index={i}
                    catalog={v}
                    accounts={accounts}
                    approvals={approved}
                    edit={edit}
                    open={(added ?? target) === i}
                    setRate={setRate}
                    set={(models) => {
                      if (models.length < v.models.length) setAdded(undefined);
                      patch({ models });
                    }}
                  />
                ))}
                {edit &&
                  (!accounts.some((a) => a.enabled) ? (
                    <p>
                      Cần một kết nối đang bật trước khi thêm model.{" "}
                      <Link
                        className="text-primary underline underline-offset-4"
                        to="/apps/$app/ai"
                        params={{ app }}
                        search={{ tab: "connections" }}
                      >
                        {roles.includes("secrets") ? "Tạo kết nối" : "Xem kết nối"}
                      </Link>
                    </p>
                  ) : adding ? (
                    <AddModel
                      accounts={accounts}
                      models={v.models}
                      initial={preferred}
                      remember={remember}
                      close={() => {
                        setAdding(false);
                        requestAnimationFrame(() => document.getElementById("catalog-add")?.focus());
                      }}
                      add={(m) => {
                        patch({ models: [...v.models, m] });
                        setAdded(v.models.length);
                        setAdding(false);
                      }}
                    />
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      id="catalog-add"
                      onClick={(event) => {
                        if (event.detail < 2) setAdding(true);
                      }}
                    >
                      Thêm model
                    </Button>
                  ))}
              </div>
              <fieldset className="min-w-0 space-y-4 border-t pt-5" disabled={!edit}>
                <h3 className="section-title">Thiết lập media</h3>
                <p>Tắt media vẫn giữ Emotion độc lập. Tỷ lệ credit/USD đã công bố áp dụng cả cho Emotion.</p>
                <Check title="Bật tạo ảnh, video và lời đọc" value={v.enabled} set={(enabled) => patch({ enabled })} />
                <AudienceEditor value={v} edit={edit} set={(audience) => patch({ audience })} />
                <div className={grid}>
                  <Num
                    title="Credit trên 1 USD"
                    min={1}
                    max={1e9}
                    value={v.creditsPerUsd}
                    set={(creditsPerUsd) => patch({ creditsPerUsd })}
                  />
                  <Formula v={v.formula} set={(formula) => patch({ formula })} />
                </div>
                {accounts.length > 0 && (
                  <details>
                    <summary>Hoàn credit khi lỗi, theo kết nối (mặc định 100%)</summary>
                    <div className={grid}>
                      {accounts.map((a) => (
                        <Optional
                          key={a.id}
                          title={a.label + " (%)"}
                          value={v.providerRefunds.find((r) => r.providerAccountId === a.id)?.percent ?? null}
                          max={100}
                          set={(percent) =>
                            patch({
                              providerRefunds: [
                                ...v.providerRefunds.filter((r) => r.providerAccountId !== a.id),
                                ...(percent === null ? [] : [{ providerAccountId: a.id, percent }]),
                              ],
                            })
                          }
                        />
                      ))}
                    </div>
                  </details>
                )}
              </fieldset>
            </>
          )}
        </Result>
      )}
    </Result>
  );
}
