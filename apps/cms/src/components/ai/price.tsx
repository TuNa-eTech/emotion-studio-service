import { PricePreview, PreviewPrice, type PriceFormula, type PriceRule, type StudioCatalog } from "@app-hub/contracts";
import { useContext, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "@/lib/api";
import { base, Choice, Facts, Field, Num, Studio, useAction } from "./shared";
import { formatUsd, parseUsd } from "./usd";

export const units: Record<PriceRule["unit"], string> = {
  request: "Mỗi lần gọi",
  image: "Mỗi ảnh",
  input_ms: "Theo thời lượng video nguồn",
  output_ms: "Theo thời lượng kết quả",
  extension_ms: "Theo thời lượng nối thêm",
  character: "Theo số ký tự",
};
const timed = (unit: PriceRule["unit"]) => unit.endsWith("_ms");
/** Đơn vị lưu là mili giây và nhóm; người nhập giá nghĩ theo giây hoặc 1.000 ký tự. */
export function perUnit({ unit, per }: PriceRule) {
  if (unit === "request") return "mỗi lần gọi";
  if (unit === "image") return "mỗi ảnh";
  if (timed(unit)) return per === 1000 ? "mỗi giây" : "mỗi " + (per / 1000).toLocaleString("vi-VN") + " giây";
  return "mỗi " + per.toLocaleString("vi-VN") + " ký tự";
}
export function priceSummary(price: PriceRule) {
  if (price.manualCredits !== null) return price.manualCredits.toLocaleString("vi-VN") + " credit " + perUnit(price);
  if (price.costVnd !== undefined) return "Vốn " + price.costVnd.toLocaleString("vi-VN") + " ₫ " + perUnit(price);
  if (price.costMicros !== null) return "Vốn " + formatUsd(price.costMicros) + " USD " + perUnit(price);
  return "Chưa có giá";
}
export function Formula({ v, set }: { v: PriceFormula; set: (v: PriceFormula) => void }) {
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
export function Cost({ title, value, set }: { title: string; value: number | null; set: (n: number | null) => void }) {
  const [raw, write] = useState(() => formatUsd(value));
  const text = Object.is(parseUsd(raw), value) ? raw : formatUsd(value);
  const invalid = Number.isNaN(value);
  const hint = useId();
  return (
    <div className="space-y-2">
      <Field title={title}>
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
export function Optional({
  title,
  value,
  set,
  max,
  min = 0,
  disabled,
}: {
  title: string;
  value: number | null;
  set: (v: number | null) => void;
  max?: number;
  min?: number;
  disabled?: boolean;
}) {
  return (
    <Field title={title}>
      <Input
        type="number"
        disabled={disabled}
        min={min}
        max={max}
        value={value ?? ""}
        onChange={(e) => set(e.target.value === "" ? null : e.target.valueAsNumber)}
      />
    </Field>
  );
}
export function Preview({ catalog, index }: { catalog: StudioCatalog; index: number }) {
  const { app } = useContext(Studio);
  const { run, busy, feedback } = useAction();
  const price = catalog.models[index]!.price;
  const [n, set] = useState(price.per);
  const sample = useRef(price.per);
  const seconds = timed(price.unit);
  const [p, show] = useState<PricePreview>();
  const sources = { manual: "nhập tay", model: "model", provider: "kết nối", default: "mặc định" };
  return (
    <div className="space-y-4 rounded-lg bg-muted p-4">
      <div className="flex flex-wrap items-end gap-3">
        <Num
          title={
            price.unit === "character" ? "Thử với số ký tự" : seconds ? "Thử với số giây" : "Thử với số " + (price.unit === "image" ? "ảnh" : "lần gọi")
          }
          min={seconds ? 0.001 : 1}
          max={seconds ? 1e4 : 1e7}
          scale={seconds ? 1000 : 1}
          value={n}
          set={(v) => {
            sample.current = v;
            set(v);
            show(undefined);
          }}
        />
        <Button
          type="button"
          variant="outline"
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
