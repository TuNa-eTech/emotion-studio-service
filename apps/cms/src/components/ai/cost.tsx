import { type PriceRule, type StudioProvider, vndToMicros } from "@app-hub/contracts";
import { useState } from "react";
import { Cost, Optional, perUnit } from "./price";
import { Choice } from "./shared";
import { formatUsd } from "./usd";

/** Giá vốn nhập bằng USD, hoặc bằng VND theo tỷ giá chung của danh mục. */
export function CostFields({
  price,
  provider,
  rate,
  setRate,
  update,
}: {
  price: PriceRule;
  provider?: StudioProvider;
  rate: number | undefined;
  setRate: (rate: number | undefined) => void;
  update: (p: Partial<PriceRule>) => void;
}) {
  const [currency, choose] = useState<"usd" | "vnd">(
    price.costVnd !== undefined || (price.costMicros === null && provider === "vilao") ? "vnd" : "usd",
  );
  return (
    <>
      <Choice
        title="Tiền tệ giá vốn"
        options={{ usd: "USD", vnd: "VND" }}
        value={currency}
        set={(next) => {
          choose(next);
          // Giữ số USD đã quy đổi, chỉ bỏ liên kết với tỷ giá.
          if (next === "usd") update({ costVnd: undefined });
        }}
      />
      {currency === "usd" ? (
        <Cost
          title={"Giá vốn " + perUnit(price) + " (USD)"}
          value={price.costMicros}
          set={(costMicros) => update({ costMicros })}
        />
      ) : (
        <>
          <Optional title="Tỷ giá: VND cho 1 USD" min={1000} max={1e6} value={rate ?? null} set={(v) => setRate(v ?? undefined)} />
          <div className="space-y-2">
            <Optional
              title={"Giá vốn " + perUnit(price) + " (VND)"}
              max={1e9}
              disabled={!rate}
              value={price.costVnd ?? null}
              set={(vnd) =>
                update(
                  vnd === null || !rate
                    ? { costVnd: undefined, costMicros: null }
                    : { costVnd: vnd, costMicros: vndToMicros(vnd, rate) },
                )
              }
            />
            <p className="text-sm text-muted-foreground">
              {!rate
                ? "Nhập tỷ giá trước. Tỷ giá dùng chung cho mọi model."
                : price.costMicros === null
                  ? "Nhập đúng giá niêm yết của người bán."
                  : "Tương đương " + formatUsd(price.costMicros) + " USD."}
            </p>
          </div>
        </>
      )}
    </>
  );
}
