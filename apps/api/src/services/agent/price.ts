import type { AgentCall, AgentUsage, AgentModelSettings } from "@app-hub/contracts";
import type { JobSnapshot } from "../../db/schema/index.ts";
import { AppError } from "../../lib/errors.ts";
import { calculate } from "../../ai/pricing.ts";

const MILLION = 1_000_000n;
const BASIS = 10_000n;
const PICTURE_TOKENS = 1_600;
const MIN_OUTPUT = 1_024;
export const CHARS_PER_TOKEN = 3;

export type Frozen = JobSnapshot & { agent: NonNullable<JobSnapshot["agent"]> };
type Tokens = Omit<AgentUsage, "estimated">;
export const unit = {
  unit: "request",
  costMicros: 1,
  per: Number(MILLION),
  manualCredits: null,
  formula: null,
} as const;

/** Giữ nguyên tích số token và đơn giá để không làm tròn riêng từng lần gọi. */
export function units(s: { agent: Pick<Frozen["agent"], "price"> }, u: Tokens) {
  const p = s.agent.price;
  return (
    BigInt(u.inputTokens - u.cachedTokens) * BigInt(p.inputMicros) +
    BigInt(u.cachedTokens) * BigInt(p.cachedMicros) +
    BigInt(u.outputTokens) * BigInt(p.outputMicros)
  );
}
export const micros = (n: bigint) => Number((n + MILLION - 1n) / MILLION);

/** Chỉ quy đổi sang credit một lần trên tổng chi phí của lượt. */
export function charge(s: Pick<Frozen, "formula" | "creditsPerUsd">, n: bigint) {
  // Tránh mất độ chính xác khi tổng tích vượt số nguyên an toàn.
  if (n <= BigInt(Number.MAX_SAFE_INTEGER) / 10n) return calculate(unit, s.formula, s.creditsPerUsd, Number(n)).credits;
  const margin = s.formula.method === "margin";
  const points = BigInt(s.formula.basisPoints);
  const d = MILLION * MILLION * (margin ? BASIS - points : BASIS);
  return Number((n * BigInt(s.creditsPerUsd) * (margin ? BASIS : BASIS + points) + d - 1n) / d);
}

/** Không tính từng byte ảnh mã hóa như văn bản khi nhà cung cấp thiếu số liệu. */
export function estimateInput(body: AgentCall, vision: boolean) {
  let pictures = 0;
  const text = JSON.stringify(body, (key, v) => {
    if (key === "image_url" && v?.url) {
      pictures++;
      return "";
    }
    return v;
  });
  if (pictures && !vision) throw new AppError("bad_request", "Model không hỗ trợ ảnh");
  return Math.ceil(new TextEncoder().encode(text).length / CHARS_PER_TOKEN) + pictures * PICTURE_TOKENS;
}

/** Dùng cùng công thức với quyết toán để tìm mức đầu ra cao nhất mà khoản giữ còn đủ trả. */
export function budget(s: Frozen, held: number, spent: bigint, body: AgentCall, last?: AgentUsage) {
  const inputTokens = estimateInput(body, s.agent.vision);
  const cachedTokens = last && !last.estimated && last.cachedTokens ? Math.min(inputTokens, last.inputTokens) : 0;
  const cost = (outputTokens: number) => units(s, { inputTokens, cachedTokens, outputTokens });
  let low = 0;
  let high = s.agent.maxOutputTokens;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (charge(s, spent + cost(mid)) <= held) low = mid;
    else high = mid - 1;
  }
  if (low < MIN_OUTPUT) throw new AppError("turn_budget_exhausted", "Credit còn giữ không đủ cho lần gọi tiếp theo");
  return { inputTokens, cachedTokens, limit: low, reservedMicros: micros(cost(low)) };
}

export const PROBE_LIMIT = 2_048;
export const PROBE_CALLS = 10;
const PROBE_INPUT = 12_000;
/** Dùng chung dự phòng của cả bài để tiền xác nhận trên CMS khớp với tiền giữ trong ngày. */
export function probeReserve(price: AgentModelSettings["price"]) {
  const inputMicros = Math.max(price.inputMicros, price.cachedMicros);
  return micros(
    units(
      { agent: { price: { ...price, inputMicros } } },
      { inputTokens: PROBE_INPUT, cachedTokens: 0, outputTokens: PROBE_CALLS * PROBE_LIMIT },
    ),
  );
}
