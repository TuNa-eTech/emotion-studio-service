import type { InsightDetail, InsightFilter, InsightTotals } from "@app-hub/contracts";
import type { Allocation, Job, Sale, UsageCall } from "./insight-data.ts";

export type Order = InsightDetail["orders"][number];
export type Lot = InsightDetail["jobs"][number]["lots"][number];
export type Part = Lot & { held: number; returned: number; estimated: boolean };

export function zero(): InsightTotals {
  return {
    requests: 0,
    succeeded: 0,
    failed: 0,
    calls: 0,
    chat: 0,
    media: 0,
    tokens: 0,
    credits: 0,
    returnedCredits: 0,
    heldCredits: 0,
    confirmed: 0,
    estimated: 0,
    pending: 0,
    running: 0,
    missing: 0,
    cost: 0,
    freeCost: 0,
    subsidy: 0,
    unchargedCost: 0,
    revenue: 0,
    fee: 0,
    unknownRevenue: 0,
    unknownFees: 0,
    estimatedFees: 0,
    profit: 0,
    orders: 0,
    gross: 0,
    refund: 0,
    cashFee: 0,
    incompleteOrders: 0,
    estimatedOrders: 0,
    net: 0,
    afterCost: 0,
  };
}

export function add(t: InsightTotals, r: InsightTotals) {
  for (const k of Object.keys(t) as (keyof InsightTotals)[]) {
    if (k !== "profit" && k !== "net" && k !== "afterCost") t[k] += r[k];
  }
}
export function finish(t: InsightTotals, cash = true) {
  const missing = t.running || t.missing;
  t.profit = missing || t.heldCredits || t.unknownRevenue || t.unknownFees ? null : t.revenue - t.fee - t.cost;
  t.net = !cash || t.incompleteOrders ? null : t.gross - t.refund - t.cashFee;
  t.afterCost = t.net === null || missing ? null : t.net - t.cost;
  return t;
}

// Chốt tỷ giá một lần ở cấp đơn, làm tròn đến µUSD gần nhất. Chia phần dư bằng mốc tích lũy.
function usd(value: number | null, sale: Sale) {
  if (value === null) return null;
  if (sale.currency === "USD") return Number.isSafeInteger(value * 10000) ? value * 10000 : null;
  if (!sale.vndPerUsd) return null;
  const rate = BigInt(sale.vndPerUsd);
  const result = Number((BigInt(value) * 1000000n + rate / 2n) / rate);
  return Number.isSafeInteger(result) ? result : null;
}
export function priceOrder(s: Sale): Order {
  return {
    orderId: s.orderId,
    channel: s.channel,
    kind: s.kind,
    at: s.at,
    currency: s.currency,
    amountMinor: s.amountMinor,
    vndPerUsd: s.vndPerUsd,
    gross: usd(s.amountMinor, s),
    refund: s.refundMinor * 10000,
    fee: usd(s.feeMinor, s),
    estimated: !!s.estimated,
  };
}

function share(value: number | null, amount: number, before: number, count: number) {
  if (!count) return 0;
  if (value === null || amount <= 0 || before < 0 || before + count > amount) return null;
  const at = (i: number) => (BigInt(value) * BigInt(i)) / BigInt(amount);
  return Number(at(before + count) - at(before));
}
export function blank(funding: Lot["funding"], credits = 0): Part {
  return {
    lotId: "—",
    funding,
    channel: null,
    credits,
    held: 0,
    returned: 0,
    estimated: false,
    revenue: credits ? null : 0,
    fee: credits ? null : 0,
    cost: 0,
  };
}
function sourceOf(l: Allocation, sale: Sale | undefined, uncharged: boolean): Lot["funding"] {
  if (uncharged) return "uncharged";
  switch (l.source) {
    case "pro":
    case "topup":
    case "trial":
      return l.source;
    case "manual":
      if (l.sourceKey.startsWith("grant:") || sale?.kind === "gift") return "gift";
      if (sale?.kind === "manual") return "manual";
  }
  return "unknown";
}

export function priceParts(j: Job, lots: Allocation[], sales: Map<string, Sale>): Part[] {
  const credits = (j.chargedCredits ?? 0) - j.adjustedCredits;
  if (lots.reduce((sum, l) => sum + l.credits, 0) !== credits) {
    return [{ ...blank("unknown", credits), revenue: null, fee: null }];
  }
  if (!lots.length)
    return [
      {
        ...blank(j.chargedCredits === null ? "unknown" : "uncharged"),
        held: j.chargedCredits === null ? j.heldCredits : 0,
        returned: j.chargedCredits === null ? 0 : j.heldCredits - credits,
      },
    ];
  return lots.map((l) => {
    const s = sales.get(l.sourceKey);
    const verified = s && s.userId === j.userId && s.credits === l.amount ? s : undefined;
    const funding = sourceOf(l, verified, credits === 0 && j.chargedCredits !== null);
    const paid = verified && verified.kind === funding && funding !== "gift" ? priceOrder(verified) : null;
    const free = funding === "gift" || funding === "trial";
    return {
      lotId: l.lotId,
      funding,
      channel: paid?.channel ?? null,
      credits: l.credits,
      held: l.held,
      returned: l.returned,
      estimated: !!(paid?.estimated && l.credits),
      cost: 0,
      revenue: free
        ? 0
        : share(paid?.gross == null ? null : paid.gross - paid.refund, l.amount - l.reversed, l.prior, l.credits),
      fee: free ? 0 : share(paid?.fee ?? null, l.amount, l.prior, l.credits),
    };
  });
}

export function sliceCost(j: Job, parts: Part[], residual: Part, call?: UsageCall) {
  const running = call
    ? call.status === "running"
    : j.closedAt === null && j.actualMicros === null && j.budgetMicros !== null;
  const actual = call ? (call.estimated ? null : call.cost) : j.actualMicros;
  const estimated = call ? (call.estimated ? call.cost : null) : j.estimatedMicros;
  const pending = running ? (call?.pending ?? j.budgetMicros ?? 0) : 0;
  const value = running ? 0 : (actual ?? estimated);
  // Khi chờ quyết toán, tạm phân bổ theo phần giữ. Sau khi chốt chỉ dùng phần thực thu.
  const weight = (p: Part) => (j.chargedCredits === null ? p.held : p.credits);
  const selected = !call || call.billed || running ? parts.filter((p) => weight(p) > 0) : [];
  const sum = selected.reduce((n, p) => n + weight(p), 0);
  if (!sum) selected.push(residual);
  let before = 0;
  return selected.map((part) => {
    const cost = share(value ?? 0, sum || 1, before, weight(part) || 1) ?? 0;
    const reserve = share(pending, sum || 1, before, weight(part) || 1) ?? 0;
    before += weight(part);
    part.cost += cost;
    return { part, cost, reserve, running, missing: value === null, estimated: actual === null };
  });
}

export function matchesPart(q: InsightFilter, p: Part) {
  return (!q.funding || q.funding === p.funding) && (!q.channel || q.channel === p.channel);
}

export function credit(t: InsightTotals, p: Part) {
  t.credits += p.credits;
  t.heldCredits += p.held;
  t.returnedCredits += p.returned;
  t.revenue += p.revenue ?? 0;
  t.fee += p.fee ?? 0;
  // Một yêu cầu có thể dùng nhiều lô cùng thiếu chứng từ. Cảnh báo tính theo lượt.
  if (p.revenue === null) t.unknownRevenue = 1;
  if (p.fee === null) t.unknownFees = 1;
  if (p.estimated) t.estimatedFees = 1;
}
