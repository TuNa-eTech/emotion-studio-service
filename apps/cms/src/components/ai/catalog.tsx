import { AudienceEditor } from "./audience";
import {
  Connection,
  PricePreview,
  PreviewPrice,
  type PriceFormula,
  type PriceRule,
  type StudioCatalog,
  type StudioModel,
} from "@app-hub/contracts";
import { useContext, useState, useRef, useId } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatUsd, parseUsd } from "./usd";
import { request } from "@/lib/api";
import { base, Studio, useRead, Result, Num, Field, Choice, Check, Facts, grid, row, useAction } from "./shared";

type Model = StudioModel;
export const operations: Record<Model["capability"], string> = {
  "image.generate.v1": "Tạo ảnh",
  "image.edit.v1": "Sửa ảnh",
  "video.generate.v1": "Tạo video",
  "video.edit.v1": "Sửa video",
  "video.extend.v1": "Nối video",
  "speech.generate.v1": "Lời đọc",
  "dialogue.generate.v1": "Hội thoại",
  "sound.generate.v1": "Âm thanh",
  "music.generate.v1": "Nhạc",
};
const roles = {
  reference: "Ảnh tham chiếu",
  first: "Khung đầu",
  last: "Khung cuối",
  source: "Tệp nguồn",
  video_reference: "Video tham chiếu",
};
const units = {
  request: "Yêu cầu",
  image: "Ảnh",
  input_ms: "Đầu vào (ms)",
  output_ms: "Đầu ra (ms)",
  extension_ms: "Phần nối (ms)",
  character: "Ký tự",
};
function defaults(capability: Model["capability"]) {
  const source = capability.includes("edit") || capability.includes("extend");
  const unit: PriceRule["unit"] = capability.startsWith("image")
    ? "image"
    : capability.startsWith("video")
      ? "request"
      : /speech|dialogue/.test(capability)
        ? "character"
        : "output_ms";
  return {
    capability,
    roles: source ? ["source" as const] : [],
    maxReferences: source ? 1 : 0,
    maxCount: 1,
    aspectRatios: [],
    resolutions: [],
    durationsMs: [],
    allowAudio: false,
    price: {
      unit,
      per: unit === "character" || unit === "output_ms" ? 1000 : 1,
      manualCredits: null,
      costMicros: null,
      formula: null,
    },
  };
}
function Formula({ v, set }: { v: PriceFormula; set: (v: PriceFormula) => void }) {
  return (
    <>
      <Choice
        title="Công thức"
        value={v.method}
        set={(method) => set({ ...v, method })}
        options={{ margin: "Biên lợi nhuận trên giá bán", markup: "Cộng lãi trên giá vốn" }}
      />
      <Num
        title="Tỷ lệ (%)"
        value={v.basisPoints}
        scale={100}
        max={v.method === "margin" ? 99.99 : 1000}
        set={(basisPoints) => set({ ...v, basisPoints })}
      />
    </>
  );
}
function Cost({ value, set }: { value: number | null; set: (n: number | null) => void }) {
  const [raw, write] = useState(() => formatUsd(value));
  const text = Object.is(parseUsd(raw), value) ? raw : formatUsd(value);
  const invalid = Number.isNaN(value);
  const hint = useId();
  return (
    <div className="space-y-2">
      <Field title="Giá vốn (USD)">
        <Input
          aria-describedby={hint}
          inputMode="decimal"
          value={text}
          placeholder="0,027"
          aria-invalid={invalid}
          onChange={(e) => {
            const next = e.target.value;
            write(next);
            set(parseUsd(next));
          }}
        />
      </Field>
      <div id={hint}>
        {invalid ? (
          <span role="alert" className="text-destructive">
            Nhập USD không âm, tối đa 6 chữ số thập phân. Không phân nhóm hàng nghìn.
          </span>
        ) : (
          <span className="text-muted-foreground font-normal">Để trống nếu chưa rõ. Nhập 0 nếu miễn phí.</span>
        )}
      </div>
    </div>
  );
}
function Optional({
  title,
  value,
  set,
  max,
  min = 0,
}: {
  title: string;
  value: number | null;
  set: (v: number | null) => void;
  max?: number;
  min?: number;
}) {
  return (
    <Field title={title}>
      <Input
        type="number"
        min={min}
        max={max}
        value={value ?? ""}
        onChange={(e) => set(e.target.value === "" ? null : e.target.valueAsNumber)}
      />
    </Field>
  );
}
function Preview({ catalog, index }: { catalog: StudioCatalog; index: number }) {
  const { app } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const price = catalog.models[index]!.price;
  const [n, set] = useState(price.per);
  const sample = useRef(price.per);
  const [p, show] = useState<PricePreview>();
  const sources = { manual: "nhập tay", model: "model", provider: "kết nối", default: "mặc định" };
  return (
    <div className="space-y-4 rounded-lg bg-muted p-4">
      <div className="flex flex-wrap items-end gap-3">
        <Num
          title={"Mẫu tính theo " + units[price.unit].toLowerCase()}
          min={1}
          max={1e7}
          value={n}
          set={(v) => {
            sample.current = v;
            set(v);
            show(undefined);
          }}
        />
        <Button
          type="button"
          disabled={busy || Number.isNaN(price.costMicros)}
          onClick={() =>
            void run(async () => {
              const result = await request(
                PricePreview,
                "POST",
                base(app) + "preview-price",
                PreviewPrice.parse({ catalog, index, units: n }),
              );
              if (n === sample.current) show(result);
            })
          }
        >
          Xem trước giá
        </Button>
        {feedback}
      </div>
      {p && !Number.isNaN(price.costMicros) && (
        <Facts
          items={{
            ["Giá bán (" + sources[p.priceSource] + ")"]: p.credits,
            "Giá gợi ý": p.suggestedCredits,
            "Vốn dự kiến (USD)": formatUsd(p.estimatedMicros) || "Chưa rõ",
            "Lãi dự kiến (USD)": formatUsd(p.profitMicros) || "Chưa rõ",
            ["Hoàn " + p.refundPercent + "% (" + sources[p.refundSource] + ")"]: p.refundCredits,
            "Credit chịu rủi ro": p.riskCredits,
          }}
        />
      )}
    </div>
  );
}
function ModelFields({
  m,
  patch,
  accounts,
  catalog,
}: {
  m: Model;
  patch: (v: Partial<Model>) => void;
  accounts: Connection[];
  catalog: StudioCatalog;
}) {
  const image = m.capability.startsWith("image"),
    video = m.capability.startsWith("video");
  const price = m.price;
  const update = (p: Partial<PriceRule>) => patch({ price: { ...price, ...p } });
  const allowed = Object.fromEntries(
    Object.entries(units).filter(
      ([k]) =>
        k === "request" ||
        (image && k === "image") ||
        (video && k === "output_ms") ||
        (video && m.roles.includes("source") && k === "input_ms") ||
        (m.capability === "video.extend.v1" && k === "extension_ms") ||
        (!image && !video && defaults(m.capability).price.unit === k),
    ),
  );
  const inherited = catalog.providerRefunds.find((r) => r.providerAccountId === m.providerAccountId)?.percent ?? 100;
  return (
    <>
      <div className={row}>
        <Check title="Bật mức này" value={m.enabled} set={(enabled) => patch({ enabled })} />
        <Check title="Mặc định" value={m.isDefault} set={(isDefault) => patch({ isDefault })} />
      </div>
      <div className={grid}>
        <Choice
          title="Thao tác"
          options={operations}
          value={m.capability}
          set={(cap) => {
            if (window.confirm("Đặt lại giới hạn, bằng chứng và giá cho thao tác mới?"))
              patch({ ...defaults(cap), evidence: "", enabled: false });
          }}
        />
        <Choice
          title="Kết nối"
          options={Object.fromEntries(
            accounts.map((a) => [a.id, a.label + " / " + a.provider + (a.enabled ? "" : " (đã tắt)")]),
          )}
          value={m.providerAccountId}
          set={(providerAccountId) => patch({ providerAccountId, evidence: "", enabled: false })}
        />
        <Field title="Mã model">
          <Input required maxLength={200} value={m.model} onChange={(e) => patch({ model: e.target.value })} />
        </Field>
        <Field title="Chất lượng">
          <Input required maxLength={40} value={m.quality} onChange={(e) => patch({ quality: e.target.value })} />
        </Field>
        <Field title="Bằng chứng tương thích">
          <Input
            required={m.enabled}
            maxLength={500}
            value={m.evidence}
            onChange={(e) => patch({ evidence: e.target.value })}
          />
        </Field>
        {image && (
          <Num title="Số ảnh tối đa" value={m.maxCount} min={1} max={16} set={(maxCount) => patch({ maxCount })} />
        )}
        {(image || video) && (
          <>
            <Field title="Tỷ lệ (cách bằng dấu phẩy)">
              <Input
                placeholder="16:9,1:1"
                value={m.aspectRatios.join(",")}
                onChange={(e) =>
                  patch({ aspectRatios: e.target.value ? e.target.value.split(",").map((s) => s.trim()) : [] })
                }
              />
            </Field>
            <Field title="Độ phân giải">
              <Input
                placeholder="720p,1080p"
                value={m.resolutions.join(",")}
                onChange={(e) =>
                  patch({ resolutions: e.target.value ? e.target.value.split(",").map((s) => s.trim()) : [] })
                }
              />
            </Field>
            <Num
              title="Tệp tối đa"
              max={16}
              value={m.maxReferences}
              set={(maxReferences) => patch({ maxReferences })}
            />
          </>
        )}
        {(video || /sound|music/.test(m.capability)) && (
          <Field title="Thời lượng (ms)">
            <Input
              placeholder="4000,8000"
              value={m.durationsMs.map((x) => x || "").join(",")}
              pattern="[0-9]+(, *[0-9]+)*"
              onChange={(e) => patch({ durationsMs: e.target.value ? e.target.value.split(",").map(Number) : [] })}
            />
          </Field>
        )}
        {video && <Check title="Cho phép âm thanh" value={m.allowAudio} set={(allowAudio) => patch({ allowAudio })} />}
      </div>
      {(image || video) && (
        <div className={row}>
          {(Object.keys(roles) as Model["roles"])
            .filter(
              (r) =>
                r === "reference" ||
                (r === "source" ? m.capability.includes("edit") || m.capability.includes("extend") : video),
            )
            .map((r) => (
              <Check
                key={r}
                title={roles[r]}
                value={m.roles.includes(r)}
                set={(on) => {
                  const next = on ? [...m.roles, r] : m.roles.filter((x) => x !== r);
                  patch({ roles: next, maxReferences: next.length ? Math.max(m.maxReferences, next.length) : 0 });
                }}
              />
            ))}
        </div>
      )}
      <h3 className="font-semibold">Giá cho mỗi nhóm đơn vị</h3>
      <div className={grid}>
        <Choice
          title="Đơn vị"
          options={allowed}
          value={price.unit}
          set={(unit) => {
            if (
              (price.costMicros === null && price.manualCredits === null) ||
              confirm("Đổi đơn vị và nhập lại giá vốn, giá tay?")
            )
              update({
                unit,
                per: ["request", "image"].includes(unit) ? 1 : 1000,
                costMicros: null,
                manualCredits: null,
              });
          }}
        />
        <Num
          title="Số đơn vị"
          min={1}
          max={["request", "image"].includes(price.unit) ? 1 : 1e6}
          value={price.per}
          set={(per) => update({ per })}
        />
        <Cost value={price.costMicros} set={(costMicros) => update({ costMicros })} />
        <Optional
          title="Giá tay (credit, ưu tiên nếu có)"
          min={1}
          value={price.manualCredits}
          set={(manualCredits) => update({ manualCredits })}
        />
        <Optional
          title={"Hoàn % (để trống dùng " + inherited + "%)"}
          max={100}
          value={m.refundPercent}
          set={(refundPercent) => patch({ refundPercent })}
        />
        <Check
          title="Công thức riêng"
          value={!!price.formula}
          set={(on) => update({ formula: on ? catalog.formula : null })}
        />
        {price.formula && <Formula v={price.formula} set={(formula) => update({ formula })} />}
      </div>
    </>
  );
}
export function Catalog({ v, set, edit }: { edit: boolean; v: StudioCatalog; set: (v: StudioCatalog) => void }) {
  const { app } = useContext(Studio);
  const q = useRead(app, "connections", z.array(Connection));
  const patch = (p: Partial<StudioCatalog>) => set({ ...v, ...p });
  return (
    <>
      <fieldset className="space-y-4" disabled={!edit}>
        <Check title="Cho phép sử dụng dịch vụ AI" value={v.enabled} set={(enabled) => patch({ enabled })} />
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
      </fieldset>
      <Result query={q}>
        {(accounts) => (
          <>
            <fieldset disabled={!edit}>
              <details>
                <summary>Hoàn theo kết nối (mặc định 100%)</summary>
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
            </fieldset>
            <h3 className="section-title">Công cụ và chất lượng</h3>
            <p className="text-muted-foreground">
              Mỗi tổ hợp tùy chọn cần đúng một mức mặc định. Máy chủ kiểm tra tính tương thích khi công bố. Nhập giá vốn
              bằng USD, ví dụ 0,027 hoặc 0.027.
            </p>
            {v.models.map((m, i) => (
              <details key={i} open={i === v.models.length - 1} className="space-y-4 border-t">
                <summary>
                  {operations[m.capability]} / {m.quality} / {m.model || "Chưa đặt mã"} {m.isDefault && "(mặc định)"}{" "}
                  {!m.enabled && "(tắt)"}
                </summary>
                <fieldset disabled={!edit} className="space-y-4">
                  <ModelFields
                    key={m.capability}
                    m={m}
                    catalog={v}
                    accounts={accounts}
                    patch={(changes) => patch({ models: v.models.map((x, j) => (j === i ? { ...x, ...changes } : x)) })}
                  />
                </fieldset>
                <Preview
                  key={JSON.stringify([m, v.creditsPerUsd, v.formula, v.providerRefunds])}
                  catalog={v}
                  index={i}
                />
                {edit && (
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      if (confirm("Xóa mức chất lượng này khỏi bản nháp?"))
                        patch({ models: v.models.filter((_, j) => j !== i) });
                    }}
                  >
                    Xóa mức này
                  </Button>
                )}
              </details>
            ))}
            {edit &&
              (accounts.length ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={v.models.length >= 128}
                  onClick={() => {
                    const a = accounts.find((c) => c.enabled) ?? accounts[0]!;
                    patch({
                      models: [
                        ...v.models,
                        {
                          ...defaults("image.generate.v1"),
                          quality: "Standard",
                          enabled: false,
                          isDefault: !v.models.length,
                          providerAccountId: a.id,
                          model: a.provider === "simulated" ? "fixture" : "",
                          evidence: "",
                          refundPercent: null,
                        },
                      ],
                    });
                  }}
                >
                  Thêm mức chất lượng
                </Button>
              ) : (
                <p>Hãy tạo kết nối trước khi thêm model.</p>
              ))}
          </>
        )}
      </Result>
    </>
  );
}
