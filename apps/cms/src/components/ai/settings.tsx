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
} from "@app-hub/contracts";
import { useBlocker } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { z } from "zod";
import { Section, Status } from "@/components/page";
import { Button } from "@/components/ui/button";
import { request } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Studio, useRead, base, Result, Num, Reason, Check, grid, row, useAction } from "./shared";
import { Catalog } from "./catalog";

function Trial({ v, set }: { v: TrialPolicy; set: (v: TrialPolicy) => void }) {
  const labels = { chat: "Tin nhắn Emotion", image: "Ảnh", video: "Video", audio: "Âm thanh" };
  return (
    <>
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
        k === "mode" ? (v === "selected" ? "Chỉ nhóm thử" : "Tất cả tài khoản đủ điều kiện")
          : k.endsWith("Micros") && typeof v === "number" ? formatUsd(v)
          : k === "style" ? callStyleInfo[v as CallStyle].name : v,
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
function Diff({ before, after }: { before: unknown; after: unknown }) {
  const a = flatten(before ?? {}),
    b = flatten(after);
  const keys = Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]);
  return (
    <details>
      <summary>So với bản đang chạy ({keys.length} thay đổi)</summary>
      {keys.map((k) => (
        <p className="border-t py-2" key={k}>
          {k} <del className="text-muted-foreground">{a[k] ?? "Chưa có"}</del> <strong>{b[k] ?? "Đã bỏ"}</strong>
        </p>
      ))}
    </details>
  );
}
type State = z.infer<typeof StudioState>;
function Publish({ state, version }: { state: State; version: StudioVersion }) {
  const { app } = useContext(Studio);
  const action = useAction();
  const audience = version.settings.scope !== "trial" ? audienceLabel(version.settings.value, version.settings.scope) : "";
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
          title + " ngay và thay thế cấu hình hiện tại?" + (audience ? " " + audience : ""),
        );
      }}
    >
      {audience && <p>Phạm vi sau khi áp dụng — {audience}</p>}
      <Reason />
      <Button disabled={action.busy}>{title}</Button>
      {action.feedback}
    </form>
  );
}
function Editor({ state }: { state: State }) {
  const { app, roles } = useContext(Studio);
  const [draft, set] = useState(state.settings);
  const dirty = draft !== state.settings;
  useBlocker({ disabled: !dirty, shouldBlockFn: () => !confirm("Bỏ thay đổi chưa lưu và rời trang?") });
  const path = "settings/" + draft.scope;
  const history = useRead(app, path + "/history", z.array(StudioVersion));
  const save = useAction();
  const edit = roles.includes("edit");
  const publish = roles.includes("publish") && !dirty && !save.busy;
  return (
    <>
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
        </div>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const reason = new FormData(e.currentTarget).get("reason");
            void save.run(
              () =>
                request(
                  StudioState,
                  "PUT",
                  base(app) + path,
                  SaveStudioDraft.parse({ revision: state.revision, settings: draft, reason }),
                ),
              "Đã lưu nháp",
            );
          }}
        >
          <fieldset className="min-w-0 space-y-4" disabled={save.busy || (!edit && draft.scope === "trial")}>
            {draft.scope === "trial" ? (
              <Trial v={draft.value} set={(value) => set({ scope: "trial", value })} />
            ) : draft.scope === "agent" ? (
              <AgentEditor
                live={!dirty && !state.draft && !!state.published?.settings.value.enabled}
                edit={edit}
                v={draft.value}
                set={(value) => set({ scope: "agent", value })}
              />
            ) : (
              <Catalog edit={edit} v={draft.value} set={(value) => set({ scope: "catalog", value })} />
            )}
          </fieldset>
          <Diff before={state.published?.settings.value} after={draft.value} />
          {edit && (
            <>
              <Reason />
              <Button
                disabled={
                  save.busy ||
                  (draft.scope === "agent" &&
                    draft.value.enabled &&
                    !draft.value.models.some((m) => m.enabled && m.isDefault))
                }
              >
                Lưu nháp
              </Button>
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
  return <Result query={query}>{(state) => <Editor key={app + "/" + state.revision} state={state} />}</Result>;
}
