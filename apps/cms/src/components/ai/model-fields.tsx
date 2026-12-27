import {
  ApproveModel,
  type Connection,
  mediaChoices,
  type MediaChoices,
  ModelApproval,
  modelSetup,
  type PriceRule,
  providerInfo,
  type StudioCatalog,
  type StudioModel,
} from "@app-hub/contracts";
import { useContext, useId, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { CostFields } from "./cost";
import { MappingFields } from "./mapping-fields";
import { Formula, Optional, perUnit, units } from "./price";
import { operations } from "./setup";
import { base, Check, Chips, Choice, Field, grid, Num, row, Studio, useAction } from "./shared";

const roles: Record<StudioModel["roles"][number], string> = {
  reference: "Ảnh tham chiếu",
  first: "Khung đầu",
  last: "Khung cuối",
  source: "Video nguồn",
  video_reference: "Video tham chiếu",
};
const seconds = (ms: number) => (ms / 1000).toLocaleString("vi-VN") + " giây";
const clash = <T,>(a: T[], b: T[]) => !a.length || !b.length || a.some((v) => b.includes(v));
/** Hai model cùng nhận một yêu cầu thì chỉ một được là mặc định. */
export const overlaps = (a: StudioModel, b: StudioModel) =>
  a.capability === b.capability &&
  clash(a.aspectRatios, b.aspectRatios) &&
  clash(a.resolutions, b.resolutions) &&
  clash(a.durationsMs, b.durationsMs);

/** Lỗi thấy được ngay khi soạn. Máy chủ vẫn kiểm tra đầy đủ lúc công bố. */
export function problems(m: StudioModel, all: StudioModel[], account: Connection | undefined): string[] {
  if (!m.enabled) return [];
  const rivals = all.filter((x) => x !== m && x.enabled && overlaps(m, x));
  const video = m.capability.startsWith("video.");
  return [
    !account?.enabled && "Kết nối đang tắt hoặc không còn.",
    account &&
      !mediaChoices(account.provider, m.model, m.capability, m.mapping) &&
      `${providerInfo[account.provider].name} chưa hỗ trợ model hoặc cách gọi này cho mục đích ${operations[m.capability].toLowerCase()}.`,
    m.price.manualCredits === null && m.price.costMicros === null && "Chưa có giá vốn hoặc giá bán.",
    !m.isDefault && !rivals.some((x) => x.isDefault) && "Mục đích này chưa có model mặc định.",
    m.isDefault && rivals.some((x) => x.isDefault) && "Có hai model mặc định cho cùng mục đích.",
    rivals.some((x) => x.quality === m.quality) && "Trùng tên chất lượng với model khác cùng mục đích.",
    video && /^(output|extension)_ms$/.test(m.price.unit) && !m.durationsMs.length && "Chọn ít nhất một thời lượng.",
  ].filter((text) => typeof text === "string");
}

export function Approval({ m, account, approved }: { m: StudioModel; account?: Connection; approved: boolean }) {
  const { app, roles: allowed } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const [reason, write] = useState("");
  if (!account || account.provider === "simulated") return null;
  const send = () =>
    void run(
      async () => {
        await request(
          z.array(ModelApproval),
          "POST",
          base(app) + "approvals",
          ApproveModel.parse({
            providerAccountId: m.providerAccountId,
            model: m.model,
            capability: m.capability,
            mapping: m.mapping,
            approved: !approved,
            reason,
          }),
        );
        write("");
      },
      approved ? "Đã thu hồi" : "Đã duyệt model",
      approved
        ? "Thu hồi " + m.model + "? App sẽ không gọi model này nữa."
        : "Duyệt " + m.model + " để " + operations[m.capability].toLowerCase() + "? Mỗi lần dùng sẽ tính tiền thật vào " + account.label + ".",
    );
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <p>
        <strong>{approved ? "Đã duyệt." : "Chưa duyệt."}</strong>{" "}
        {approved
          ? "App được gọi model này khi danh mục đã công bố."
          : "App chỉ được gọi model này sau khi có người duyệt. Đổi cách gọi thì phải duyệt lại."}{" "}
        <span className="text-muted-foreground">
          Gửi tới <span className="font-mono text-sm">{account.baseUrl}</span>
        </span>
      </p>
      {allowed.includes("publish") ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-0 flex-auto basis-60">
            <Field title={approved ? "Lý do thu hồi" : "Lý do duyệt"}>
              <Input
                maxLength={500}
                autoComplete="off"
                value={reason}
                onChange={(e) => write(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.preventDefault();
                }}
              />
            </Field>
          </div>
          <Button
            type="button"
            variant={approved ? "destructive" : "default"}
            disabled={busy || !reason.trim() || !m.model}
            onClick={send}
          >
            {approved ? "Thu hồi" : "Duyệt model"}
          </Button>
          {feedback}
        </div>
      ) : (
        !approved && <p>Cần người có quyền công bố duyệt.</p>
      )}
    </div>
  );
}

function Quality({ m, choices, patch }: { m: StudioModel; choices: MediaChoices; patch: (v: Partial<StudioModel>) => void }) {
  const list = useId();
  // Danh sách chỉ có một tên nghĩa là không gửi chất lượng đi.
  const sent = choices.qualities.length > 1;
  if (!choices.freeQuality && choices.qualities.includes(m.quality))
    return (
      <Choice
        title="Chất lượng"
        value={m.quality}
        options={Object.fromEntries(choices.qualities.map((q) => [q, q]))}
        set={(quality) => patch({ quality })}
      />
    );
  return (
    <div className="space-y-2">
      <Field title="Tên chất lượng">
        <Input
          required
          maxLength={40}
          list={list}
          value={m.quality}
          onChange={(e) => patch({ quality: e.target.value })}
        />
      </Field>
      <datalist id={list}>
        {choices.qualities.map((q) => (
          <option key={q} value={q} />
        ))}
      </datalist>
      <p className="text-sm text-muted-foreground">
        {sent
          ? "Low, Medium, High, Standard, HD được gửi cho nhà cung cấp. Tên khác chỉ hiện cho người dùng."
          : "Tên người dùng thấy khi chọn. Không gửi cho nhà cung cấp."}
      </p>
    </div>
  );
}

export function ModelFields({
  m,
  patch,
  accounts,
  catalog,
  setRate,
}: {
  m: StudioModel;
  patch: (v: Partial<StudioModel>) => void;
  accounts: Connection[];
  catalog: StudioCatalog;
  setRate: (rate: number | undefined) => void;
}) {
  const image = m.capability.startsWith("image."),
    video = m.capability.startsWith("video.");
  const account = accounts.find((a) => a.id === m.providerAccountId);
  const choices = account ? mediaChoices(account.provider, m.model, m.capability, m.mapping) : null;
  const price = m.price;
  const update = (p: Partial<PriceRule>) => patch({ price: { ...price, ...p } });
  const inherited = catalog.providerRefunds.find((r) => r.providerAccountId === m.providerAccountId)?.percent ?? 100;
  const allowed = (Object.keys(units) as PriceRule["unit"][]).filter(
    (unit) =>
      unit === price.unit ||
      unit === "request" ||
      (image && unit === "image") ||
      (video && unit === "output_ms") ||
      (m.roles.includes("source") && video && unit === "input_ms") ||
      (m.capability === "video.extend.v1" && unit === "extension_ms") ||
      (m.capability === "speech.generate.v1" && unit === "character"),
  );
  return (
    <div className="space-y-6">
      <div className={grid}>
        <Choice
          title="Mục đích"
          options={Object.fromEntries(
            (Object.keys(operations) as StudioModel["capability"][])
              .filter((c) => c === m.capability || (account && mediaChoices(account.provider, m.model, c)))
              .map((c) => [c, operations[c]]),
          )}
          value={m.capability}
          set={(capability) => {
            const next = account && modelSetup(account.provider, m.model, capability);
            if (next && window.confirm("Đổi mục đích sẽ đặt lại cách gọi, lựa chọn và giá của model này?"))
              patch({ mapping: undefined, ...next });
          }}
        />
        <Choice
          title="Kết nối"
          options={Object.fromEntries(accounts.map((a) => [a.id, a.label + (a.enabled ? "" : " (đã tắt)")]))}
          value={m.providerAccountId}
          set={(providerAccountId) => {
            const provider = accounts.find((a) => a.id === providerAccountId)?.provider;
            // Runway và mô phỏng có bộ xử lý riêng, không nhận cách gọi tự chọn.
            patch({ providerAccountId, ...(provider !== "vilao" && provider !== "custom" && { mapping: undefined }) });
          }}
        />
        <Field title="Tên model">
          <Input
            required
            maxLength={200}
            spellCheck={false}
            autoComplete="off"
            className="font-mono"
            value={m.model}
            onChange={(e) => patch({ model: e.target.value.trim() })}
          />
        </Field>
      </div>

      {account && <MappingFields m={m} provider={account.provider} patch={patch} />}

      {choices && (
        <section className="space-y-4">
          <h4 className="font-semibold">Người dùng được chọn gì</h4>
          <div className={grid}>
            <Quality m={m} choices={choices} patch={patch} />
            {choices.maxCount > 1 && (
              <Num
                title="Số ảnh tối đa mỗi lần"
                value={m.maxCount}
                min={1}
                max={choices.maxCount}
                set={(maxCount) => patch({ maxCount })}
              />
            )}
          </div>
          <Chips
            title="Tỷ lệ khung"
            value={m.aspectRatios}
            options={choices.aspectRatios}
            set={(aspectRatios) => patch({ aspectRatios })}
          />
          {(video || m.resolutions.length > 0) && (
            <Chips
              title="Độ phân giải"
              value={m.resolutions}
              options={choices.resolutions}
              set={(resolutions) => patch({ resolutions })}
            />
          )}
          {!m.mapping?.fixedDuration && (
            <Chips
              title="Thời lượng"
              value={m.durationsMs}
              options={choices.durationsMs}
              label={seconds}
              set={(durationsMs) => patch({ durationsMs })}
            />
          )}
          <Chips
            title="Tệp người dùng gửi kèm"
            value={m.roles}
            options={choices.roles}
            label={(r) => roles[r]}
            set={(next) =>
              patch({ roles: next, maxReferences: next.length ? Math.max(m.maxReferences || 1, next.length) : 0 })
            }
          />
          {m.roles.length > 0 && choices.maxReferences > 1 && (
            <div className={grid}>
              <Num
                title="Số tệp tối đa"
                min={1}
                max={choices.maxReferences}
                value={m.maxReferences}
                set={(maxReferences) => patch({ maxReferences })}
              />
            </div>
          )}
          {choices.audio && (
            <Check title="Cho phép tạo âm thanh" value={m.allowAudio} set={(allowAudio) => patch({ allowAudio })} />
          )}
        </section>
      )}

      <section className="space-y-4">
        <h4 className="font-semibold">Giá</h4>
        <div className={grid}>
          <Choice
            title="Cách tính"
            options={Object.fromEntries(allowed.map((u) => [u, units[u]]))}
            value={price.unit}
            set={(unit) => {
              if (
                (price.costMicros === null && price.manualCredits === null) ||
                confirm("Đổi cách tính và nhập lại giá vốn, giá bán?")
              )
                update({
                  unit,
                  per: ["request", "image"].includes(unit) ? 1 : 1000,
                  costMicros: null,
                  costVnd: undefined,
                  manualCredits: null,
                });
            }}
          />
          <CostFields
            price={price}
            provider={account?.provider}
            rate={catalog.vndPerUsd}
            setRate={setRate}
            update={update}
          />
          <div className="space-y-2">
            <Optional
              title={"Giá bán " + perUnit(price) + " (credit)"}
              min={1}
              value={price.manualCredits}
              set={(manualCredits) => update({ manualCredits })}
            />
            <p className="text-sm text-muted-foreground">Để trống thì tính từ giá vốn theo công thức chung.</p>
          </div>
        </div>
      </section>

      <details>
        <summary>Tùy chọn nâng cao</summary>
        <div className="space-y-4 pt-2">
          <div className={grid}>
            {!["request", "image"].includes(price.unit) && (
              <Num
                title={price.unit === "character" ? "Số ký tự mỗi nhóm giá" : "Số giây mỗi nhóm giá"}
                min={price.unit === "character" ? 1 : 0.001}
                max={price.unit === "character" ? 1e6 : 1000}
                scale={price.unit === "character" ? 1 : 1000}
                value={price.per}
                set={(per) => update({ per })}
              />
            )}
            <Optional
              title={"Hoàn khi lỗi % (để trống dùng " + inherited + "%)"}
              max={100}
              value={m.refundPercent}
              set={(refundPercent) => patch({ refundPercent })}
            />
            <Field title="Ghi chú kiểm chứng">
              <Input maxLength={500} value={m.evidence} onChange={(e) => patch({ evidence: e.target.value })} />
            </Field>
          </div>
          <div className={row}>
            <Check
              title="Dùng công thức giá riêng"
              value={!!price.formula}
              set={(on) => update({ formula: on ? catalog.formula : null })}
            />
          </div>
          {price.formula && (
            <div className={grid}>
              <Formula v={price.formula} set={(formula) => update({ formula })} />
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
