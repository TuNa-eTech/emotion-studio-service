import { AgentEditor } from "./agent";
import { audienceLabel } from "./audience-label";
import { formatUsd } from "./usd";
import {
  callStyleInfo,
  type CallStyle,
  StudioState,
  StudioVersion,
  SaveStudioDraft,
  PublishStudio,
  type StudioScope,
  type TrialPolicy,
  type StudioSettings,
  type AgentSettings,
} from "@app-hub/contracts";
import { Link, useBlocker, useSearch } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { useApprovals, useConnections } from "./setup";
import { minimumCredits, modelErrors, publishProblems } from "./agent-rules";
import { formatNumber } from "@/lib/format";
import { useContext, useState } from "react";
import { z } from "zod";
import { Section, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ApiRequestError, request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Studio, useRead, base, Result, Num, Reason, Check, grid, row, useAction } from "./shared";
import { Catalog } from "./catalog";

function Trial({ v, set }: { v: TrialPolicy; set: (v: TrialPolicy) => void }) {
  const { app } = useContext(Studio);
  const labels = { chat: "Tin nhắn Emotion", image: "Ảnh", video: "Video", audio: "Âm thanh" };
  return (
    <>
      <p>
        <Link className="underline" to="/apps/$app/ai" params={{ app }} search={{ tab: "agent" }}>
          Cấu hình Emotion
        </Link>{" "}
        · Đặt 0 để tắt quà chat. Credit cấp tay vẫn dùng được khi tài khoản đủ điều kiện.
      </p>
      <Check title="Mở Trial" value={v.enabled} set={(enabled) => set({ ...v, enabled })} />
      <Num title="Credit mỗi tháng" min={1} max={1e9} value={v.credits} set={(credits) => set({ ...v, credits })} />
      <p>
        Giới hạn yêu cầu mỗi tháng theo giờ UTC. Tắt rồi mở lại vẫn giữ lượt đã dùng trong kỳ. Đổi quà không cấp lại
        credit cho tài khoản đã nhận trong tháng.
      </p>
      <div className={grid}>
        {(["image", "video", "audio", "chat"] as const).map((k) => (
          <Num
            key={k}
            title={labels[k]}
            value={v.limits[k] ?? 0}
            max={1e6}
            set={(n) => set({ ...v, limits: { ...v.limits, [k]: n } })}
          />
        ))}
      </div>
    </>
  );
}
const labels: Record<string, string> = {
  chat: "Tin nhắn Emotion",
  dailyMicros: "Ngân sách ngày USD",
  maxOpenTurns: "Tin nhắn mở mỗi người",
  name: "Tên hiển thị",
  id: "Mã",
  vision: "Xem ảnh",
  contextTokens: "Ngữ cảnh",
  maxOutputTokens: "Token đầu ra",
  efforts: "Mức suy nghĩ",
  defaultEffort: "Mức mặc định",
  ceilingCredits: "Trần credit",
  calling: "Cách gọi",
  outputField: "Giới hạn đầu ra",
  reasoningEffort: "Gửi mức suy nghĩ",
  includeUsage: "Yêu cầu số token",
  returnReasoning: "Gửi lại suy nghĩ",
  inputMicros: "Đầu vào USD",
  outputMicros: "Đầu ra USD",
  cachedMicros: "Dùng lại USD",
  inputVnd: "Đầu vào VND",
  cachedVnd: "Dùng lại VND",
  outputVnd: "Đầu ra VND",
  audience: "Phạm vi AI",
  mode: "Chế độ",
  userIds: "Mã người dùng",
  enabled: "Bật",
  credits: "Credit",
  limits: "Lượt",
  image: "Ảnh",
  video: "Video",
  audio: "Âm thanh",
  models: "Model",
  providerRefunds: "Hoàn theo kết nối",
  creditsPerUsd: "Credit/USD",
  formula: "Công thức",
  basisPoints: "Điểm cơ bản",
  method: "Cách tính",
  price: "Giá",
  manualCredits: "Giá bán",
  costMicros: "Vốn USD",
  per: "Mỗi",
  unit: "Đơn vị",
  isDefault: "Mặc định",
  quality: "Chất lượng",
  capability: "Mục đích",
  providerAccountId: "Kết nối",
  refundPercent: "Hoàn %",
  percent: "%",
  evidence: "Ghi chú kiểm chứng",
  model: "Tên model",
  aspectRatios: "Tỷ lệ",
  resolutions: "Độ phân giải",
  durationsMs: "Thời lượng ms",
  maxReferences: "Số tệp",
  roles: "Vai trò",
  allowAudio: "Âm thanh",
  maxCount: "Số kết quả",
  mapping: "Cách gọi",
  style: "Dạng API",
  size: "Gửi kích thước",
  sendQuality: "Gửi chất lượng",
  fixedDuration: "Thời lượng cố định",
  costVnd: "Vốn VND",
  vndPerUsd: "VND/USD",
};
function flatten(value: unknown, path = "", output: Record<string, string> = {}) {
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value))
      flatten(
        k === "mode"
          ? v === "selected"
            ? "Chỉ nhóm thử"
            : "Tất cả tài khoản đủ điều kiện"
          : k.endsWith("Micros") && typeof v === "number"
            ? formatUsd(v)
            : k === "style"
              ? callStyleInfo[v as CallStyle].name
              : v,
        path + " " + (labels[k] ?? (/^\d+$/.test(k) ? Number(k) + 1 : k)),
        output,
      );
  else if (value !== undefined) {
    if (path.includes("Mức suy nghĩ") || path.endsWith("Mức mặc định")) {
      output[path] = value === "low" ? "Thấp" : value === "medium" ? "Vừa" : value === "high" ? "Cao" : "Không gửi";
      return output;
    }
    if (path.endsWith("Cách tính")) {
      output[path] = value === "margin" ? "Biên lợi nhuận" : "Cộng lãi";
      return output;
    }
    output[path] = typeof value === "boolean" ? (value ? "Có" : "Không") : String(value ?? "Kế thừa / chưa đặt");
  }
  return output;
}
function Diff({ before, after, label = "So với bản đang chạy" }: { before: unknown; after: unknown; label?: string }) {
  const a = flatten(before ?? {}),
    b = flatten(after);
  const keys = Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);
  return (
    <details>
      <summary>
        {label} ({keys.length} thay đổi)
      </summary>
      {keys.map((k) => (
        <p className="border-t py-2" key={k}>
          {k} <del className="text-muted-foreground">{a[k] ?? "Chưa có"}</del> <strong>{b[k] ?? "Đã bỏ"}</strong>
        </p>
      ))}
    </details>
  );
}
type State = z.infer<typeof StudioState>;
function summary(v: AgentSettings) {
  const enabled = v.models.filter((m) => m.enabled);
  return [
    v.enabled ? "Bật Emotion" : "Tắt Emotion",
    enabled.length + " model bật",
    "Mặc định " + (enabled.find((m) => m.isDefault)?.name ?? "chưa chọn"),
    formatUsd(v.dailyMicros) + " USD/ngày UTC",
    ...enabled.map(
      (m) =>
        m.name +
        " (" +
        m.id +
        ") · " +
        [m.price.inputMicros, m.price.cachedMicros, m.price.outputMicros].map(formatUsd).join(" / ") +
        " USD mỗi triệu token vào / dùng lại / ra · Trần " +
        formatNumber(m.ceilingCredits) +
        " credit · Tối thiểu " +
        formatNumber(minimumCredits(m.ceilingCredits)) +
        " credit",
    ),
  ].join("\n");
}

function Publish({ state, version }: { state: State; version: StudioVersion }) {
  if (version.settings.scope !== "agent") return <PublishForm state={state} version={version} />;
  return <PublishAgent state={state} version={version} value={version.settings.value} />;
}

function PublishAgent({ state, version, value }: { state: State; version: StudioVersion; value: AgentSettings }) {
  const { app } = useContext(Studio);
  const accounts = useConnections(app);
  const approvals = useApprovals(app);
  const problems =
    value.enabled && (!accounts.isSuccess || !approvals.isSuccess)
      ? ["Cần tải được kết nối và phê duyệt trước khi mở dịch vụ."]
      : publishProblems(value, accounts.data ?? [], approvals.data ?? []);
  return (
    <>
      <div className="rounded-lg bg-muted p-4">
        <strong>Áp dụng cho toàn bộ Emotion</strong>
        <p className="whitespace-pre-line">{summary(value)}</p>
        {problems.length > 0 && (
          <p role="alert" className="text-destructive">
            {problems.join(" ")}
          </p>
        )}
      </div>
      <PublishForm state={state} version={version} disabled={!!problems.length} detail={summary(value)} />
    </>
  );
}

function PublishForm({
  state,
  version,
  disabled,
  detail,
}: {
  state: State;
  version: StudioVersion;
  disabled?: boolean;
  detail?: string;
}) {
  const { app } = useContext(Studio);
  const action = useAction();
  const audience =
    version.settings.scope !== "trial" ? audienceLabel(version.settings.value, version.settings.scope) : "";
  const title = (version.published ? "Khôi phục" : "Công bố") + " bản " + version.revision;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const reason = new FormData(e.currentTarget).get("reason");
        void action.run(
          () =>
            request(
              StudioState,
              "POST",
              base(app) + "settings/" + state.settings.scope + "/publish",
              PublishStudio.parse({ reason, revision: state.revision, version: version.id }),
            ),
          "Đã công bố",
          title +
            " ngay và thay thế cấu hình hiện tại?" +
            (audience ? " " + audience : "") +
            (detail ? "\n" + detail : ""),
        );
      }}
    >
      {audience && <p>Phạm vi sau khi áp dụng — {audience}</p>}
      <Reason />
      <Button disabled={action.busy || disabled}>{title}</Button>
      {action.feedback}
    </form>
  );
}
function Editor({ state }: { state: State }) {
  const { app, roles } = useContext(Studio);
  const client = useQueryClient();
  const [local, update] = useState<{ revision: number; settings: StudioSettings }>();
  // Chỉ gợi ý nhóm thử trên màn hình thiết lập đầu tiên. Không sửa phạm vi đã lưu.
  const initial: StudioSettings =
    state.settings.scope === "agent" && !state.revision
      ? { scope: "agent", value: { ...state.settings.value, audience: { mode: "selected", userIds: [] } } }
      : state.settings;
  const draft = local?.settings ?? initial;
  const dirty = !!local;
  const stale = local && local.revision !== state.revision;
  const set = (settings: StudioSettings) => update({ revision: local?.revision ?? state.revision, settings });
  const blocker = useBlocker({ disabled: !dirty, shouldBlockFn: () => true, withResolver: true });
  const { row: index, version } = useSearch({ from: "/apps/$app/ai" });
  const target = version === state.revision ? index : undefined;
  const path = "settings/" + draft.scope;
  const history = useRead(app, path + "/history", z.array(StudioVersion));
  const save = useAction();
  const edit = roles.includes("edit");
  const publish = roles.includes("publish") && !dirty && !save.busy;
  const invalid =
    draft.scope === "agent" &&
    (draft.value.models.some((m) => modelErrors(m, draft.value.models).length) ||
      (draft.value.enabled && draft.value.models.filter((m) => m.enabled && m.isDefault).length !== 1));
  function persist(reason: FormDataEntryValue | null, proceed?: () => void) {
    if (!edit || stale || invalid) return;
    void save.run(async () => {
      const queryKey = ["studio", app, path];
      try {
        const body = SaveStudioDraft.parse({ revision: local?.revision ?? state.revision, settings: draft, reason });
        const next = await request(StudioState, "PUT", base(app) + path, body);
        client.setQueryData(queryKey, next);
        update(undefined);
        proceed?.();
      } catch (e) {
        if (e instanceof ApiRequestError && e.status === 409) await client.invalidateQueries({ queryKey });
        throw e;
      }
    }, "Đã lưu nháp");
  }
  return (
    <>
      {blocker.status === "blocked" && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open && !save.busy) blocker.reset();
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="overlay" />
            <Dialog.Content className="modal space-y-4">
              <Dialog.Title className="text-lg font-semibold">Thay đổi chưa lưu</Dialog.Title>
              <Dialog.Description>
                {stale
                  ? "Đã có phiên bản mới. Ở lại để so sánh hai bản."
                  : invalid
                    ? "Cần sửa model trước khi lưu."
                    : "Lưu vào đúng bản nháp hiện tại trước khi rời trang?"}
              </Dialog.Description>
              <form
                className="space-y-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  persist(new FormData(e.currentTarget).get("reason"), blocker.proceed);
                }}
              >
                {edit && !stale && !invalid && <Reason />}
                <div className={row}>
                  <Button disabled={save.busy} type="button" variant="outline" onClick={blocker.reset}>
                    Ở lại
                  </Button>
                  {edit && <Button disabled={save.busy || stale || invalid}>Lưu nháp và tiếp tục</Button>}
                  <Button type="button" variant="destructive" disabled={save.busy} onClick={blocker.proceed}>
                    Bỏ thay đổi
                  </Button>
                </div>
                {save.feedback}
              </form>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
      <Section title={draft.scope === "trial" ? "Hạn mức Trial" : draft.scope === "agent" ? "Emotion" : "Model và giá"}>
        <div className={row}>
          <Status active={!!state.published?.settings.value.enabled}>
            {state.published
              ? "Bản " + state.published.revision + (state.published.settings.value.enabled ? " đang bật" : " đang tắt")
              : "Chưa công bố"}
          </Status>
          {state.published && state.published.settings.scope !== "trial" && (
            <span>{audienceLabel(state.published.settings.value, state.published.settings.scope)}</span>
          )}
          {state.draft && (
            <span>
              Nháp {state.draft.revision} của {state.draft.actor} / {state.draft.reason}
            </span>
          )}
          {dirty && "Chưa lưu"}
          {draft.scope === "agent" && (
            <Link className="underline" to="/apps/$app/ai" params={{ app }} search={{ tab: "connections" }}>
              Xem kết nối
            </Link>
          )}
        </div>
        {version !== undefined && version !== state.revision && (
          <p role="status">Bản {version} khác bản đang chỉnh sửa. Xem phần so sánh và lịch sử trước khi thay đổi.</p>
        )}
        {stale && (
          <div role="alert" className="space-y-2 rounded-lg border p-4">
            <p>
              Đã có bản {state.revision} mới hơn bản {local.revision} đang sửa. Nội dung trên máy vẫn còn và chưa ghi đè
              bản mới.
            </p>
            <Diff before={state.settings.value} after={draft.value} label="So với bản mới nhất" />
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                if (confirm("Bỏ thay đổi trên máy và dùng bản mới nhất?")) update(undefined);
              }}
            >
              Nạp bản mới nhất
            </Button>
          </div>
        )}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            persist(new FormData(e.currentTarget).get("reason"));
          }}
        >
          <fieldset className="min-w-0 space-y-4" disabled={save.busy || (!edit && draft.scope === "trial")}>
            {draft.scope === "trial" ? (
              <Trial v={draft.value} set={(value) => set({ scope: "trial", value })} />
            ) : draft.scope === "agent" ? (
              <AgentEditor
                first={state.revision === 0}
                limit={
                  state.published?.settings.scope === "agent" ? state.published.settings.value.dailyMicros : undefined
                }
                target={target}
                live={!dirty && !state.draft && !!state.published?.settings.value.enabled}
                edit={edit}
                v={draft.value}
                set={(value) => set({ scope: "agent", value })}
              />
            ) : (
              <Catalog target={target} edit={edit} v={draft.value} set={(value) => set({ scope: "catalog", value })} />
            )}
          </fieldset>
          <Diff before={state.published?.settings.value} after={draft.value} />
          {edit && (
            <>
              <Reason />
              <Button disabled={save.busy || stale || invalid}>Lưu nháp</Button>
              {save.feedback}
            </>
          )}
        </form>
        {state.draft && publish && <Publish state={state} version={state.draft} />}
      </Section>
      <Section title="Lịch sử phiên bản">
        <Result query={history}>
          {(list) =>
            list.length
              ? list.map((v) => (
                  <details key={v.id} className="border-t">
                    <summary>
                      {v.published ? "Công bố" : "Nháp"} {v.revision} / {formatDate(v.createdAt)} / {v.actor}
                    </summary>
                    <p>{v.reason}</p>
                    <Diff before={state.published?.settings.value} after={v.settings.value} />
                    {publish && v.published && v.id !== state.published?.id && <Publish state={state} version={v} />}
                  </details>
                ))
              : "Chưa có phiên bản."
          }
        </Result>
      </Section>
    </>
  );
}
export function Settings({ scope }: { scope: StudioScope }) {
  const { app } = useContext(Studio);
  const query = useRead(app, "settings/" + scope, StudioState);
  if (!query.data) return <Result query={query}>{() => null}</Result>;
  return (
    <>
      {query.isError && (
        <p role="alert">
          Chưa làm mới được cấu hình. Nội dung đang sửa được giữ lại.{" "}
          <Button type="button" variant="outline" onClick={() => void query.refetch()}>
            Thử lại
          </Button>
        </p>
      )}
      <Editor key={app + "/" + scope} state={query.data} />
    </>
  );
}
