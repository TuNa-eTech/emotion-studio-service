import type {
  AudioRequest,
  AiRequest,
  PlannedAsset,
  PriceFormula,
  PricePreview,
  PriceRule,
  StudioCatalog,
  StudioModel,
} from "@app-hub/contracts";
import { isVisual } from "@app-hub/contracts";
import { AppError } from "../lib/errors.ts";

export type ProviderId = "simulated";

interface Price {
  provider: ProviderId;
  /** Số credit cho 1000 đơn vị. Đơn vị là ký tự với giọng nói, mili giây với âm thanh và nhạc. */
  creditsPer1000: number;
}

// TODO: đây là giá tạm. Đặt lại theo giá vốn của nhà cung cấp trước khi bán.
const PRICES: Record<AudioRequest["capability"], Price> = {
  "speech.generate.v1": { provider: "simulated", creditsPer1000: 1000 },
  "dialogue.generate.v1": { provider: "simulated", creditsPer1000: 1000 },
  "sound.generate.v1": { provider: "simulated", creditsPer1000: 100 },
  "music.generate.v1": { provider: "simulated", creditsPer1000: 50 },
};

export function countUnits(request: AudioRequest): number {
  switch (request.capability) {
    case "speech.generate.v1":
      return request.input.text.length;
    case "dialogue.generate.v1":
      return request.input.turns.reduce((sum, turn) => sum + turn.text.length, 0);
    case "sound.generate.v1":
    case "music.generate.v1":
      return request.input.durationMs;
  }
}

/** Làm tròn lên, nên yêu cầu nhỏ nhất vẫn tốn ít nhất 1 credit. */
export const creditsFor = (units: number, creditsPer1000: number) => Math.ceil((units * creditsPer1000) / 1000);

export const priceOf = (request: AudioRequest): Price => PRICES[request.capability];

export const unsupported = () => new AppError("unsupported_options", "Lựa chọn này chưa được hỗ trợ");

function exact(value: bigint) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw unsupported();
  return amount;
}

function ceil(n: bigint, d: bigint) {
  if (n < 0n || d <= 0n) throw unsupported();
  return exact((n + d - 1n) / d);
}

export const refundFor = (amount: number, percent: number) => ceil(BigInt(amount) * BigInt(percent), 100n);

/** Giữ phân số đến bước cuối. Giá thủ công có cùng đơn vị với giá vốn. */
export function calculate(price: PriceRule, formula: PriceFormula, creditsPerUsd: number, units: number) {
  if (!Number.isSafeInteger(units) || units < 0 || price.per <= 0 || creditsPerUsd <= 0) throw unsupported();
  const n = BigInt(units),
    d = BigInt(price.per);
  const cost = price.costMicros === null ? null : BigInt(price.costMicros) * n;
  const rate = BigInt(creditsPerUsd);
  const points = BigInt(formula.basisPoints);
  const margin = formula.method === "margin";
  const suggestedCredits =
    cost === null
      ? null
      : ceil(
          cost * rate * (margin ? 10_000n : 10_000n + points),
          d * 1_000_000n * (margin ? 10_000n - points : 10_000n),
        );
  const credits = price.manualCredits !== null ? ceil(BigInt(price.manualCredits) * n, d) : suggestedCredits;
  if (credits === null || (units > 0 && credits <= 0)) throw unsupported();
  const estimatedMicros = cost === null ? null : ceil(cost, d);
  return { credits, estimatedMicros, suggestedCredits };
}

export function preview(catalog: StudioCatalog, model: StudioModel | undefined, units: number): PricePreview {
  if (!model) throw unsupported();
  const price = model.price;
  const calc = calculate(price, price.formula ?? catalog.formula, catalog.creditsPerUsd, units);
  const provider = catalog.providerRefunds.find((p) => p.providerAccountId === model.providerAccountId);
  const percent = model.refundPercent ?? provider?.percent ?? 100;
  const refundCredits = refundFor(calc.credits, percent);
  return {
    ...calc,
    profitMicros:
      calc.estimatedMicros === null
        ? null
        : exact((BigInt(calc.credits) * 1_000_000n) / BigInt(catalog.creditsPerUsd) - BigInt(calc.estimatedMicros)),
    priceSource: price.manualCredits !== null ? "manual" : price.formula ? "model" : "default",
    refundSource: model.refundPercent !== null ? "model" : provider ? "provider" : "default",
    refundPercent: percent,
    refundCredits,
    riskCredits: calc.credits - refundCredits,
  };
}

export function billableUnits(request: AiRequest, unit: PriceRule["unit"], assets: PlannedAsset[]) {
  if (unit === "request") return 1;
  if (!isVisual(request)) {
    const speech = request.capability === "speech.generate.v1" || request.capability === "dialogue.generate.v1";
    if (unit !== (speech ? "character" : "output_ms")) throw unsupported();
    return countUnits(request);
  }
  if (unit === "image" && request.capability.startsWith("image.")) return request.input.count ?? 1;
  if (unit === "input_ms") {
    const source = assets.find((a) => a.role === "source");
    if (!source?.durationMs) throw unsupported();
    return source.durationMs;
  }
  if ((unit === "output_ms" || unit === "extension_ms") && request.input.durationMs) return request.input.durationMs;
  throw unsupported();
}
