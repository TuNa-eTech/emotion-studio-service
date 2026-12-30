import {
  InsightDetail,
  InsightOverview,
  InsightUsers,
  type InsightFilter,
  type InsightTotals,
  type InsightUser,
} from "@app-hub/contracts";
import { notFound } from "../../lib/errors.ts";
import { csvCell } from "./finance.ts";
import { insightData, type Actor, type Job, type UsageCall } from "./insight-data.ts";
import {
  add,
  blank,
  credit,
  finish,
  matchesPart,
  priceOrder,
  priceParts,
  sliceCost,
  zero,
  type Part,
} from "./insight-money.ts";

type Group = { totals: InsightTotals; users: Set<string>; vnd: number; usdCents: number };
type Groups = Map<string, Group>;
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
function get<K, T>(map: Map<K, T>, key: K, create: () => T) {
  let v = map.get(key);
  if (v === undefined) {
    v = create();
    map.set(key, v);
  }
  return v;
}
function bucket(map: Groups, key: string, userId?: string) {
  const item = get(map, key, () => ({ totals: zero(), users: new Set<string>(), vnd: 0, usdCents: 0 }));
  if (userId) item.users.add(userId);
  return item;
}
function byJob<T extends { jobId: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const r of rows) get(map, r.jobId, () => []).push(r);
  return map;
}
const groups = (map: Groups, cash = false) =>
  Array.from(map, ([key, g]) => ({
    key,
    users: g.users.size,
    totals: finish(g.totals, cash),
    vnd: g.vnd,
    usdCents: g.usdCents,
  })).sort((a, b) => b.totals.cost - a.totals.cost || b.totals.gross - a.totals.gross || a.key.localeCompare(b.key));

type Mode = "users" | "overview" | "detail" | "export";
export async function insights(env: Env, app: string, q: InsightFilter, mode: "users"): Promise<InsightUsers>;
export async function insights(env: Env, app: string, q: InsightFilter, mode: "detail"): Promise<InsightDetail>;
export async function insights(env: Env, app: string, q: InsightFilter, mode: "overview"): Promise<InsightOverview>;
export async function insights(env: Env, app: string, q: InsightFilter, mode: "export"): Promise<{ csv: string }>;
export async function insights(env: Env, app: string, q: InsightFilter, mode: Mode) {
  const data = await insightData(env, app, q);
  const lots = byJob(data.lots),
    calls = byJob(data.calls);
  const sales = new Map(data.sales.map((s) => [s.sourceKey, s]));
  const people = new Map<string, InsightUser>(),
    daily = new Map<string, InsightTotals>();
  const funding: Groups = new Map(),
    channels: Groups = new Map(),
    plans: Groups = new Map(),
    providers: Groups = new Map(),
    accounts: Groups = new Map(),
    models: Groups = new Map(),
    kinds: Groups = new Map();
  const jobs: InsightDetail["jobs"] = [],
    orders: InsightDetail["orders"] = [];
  const overall = mode === "overview",
    detail = mode === "detail";
  const totals = zero(),
    internal = zero(),
    unattributed = zero();
  const technical = !!(q.provider || q.providerAccountId || q.kind || q.model || q.status || q.plan || q.funding);
  const page = <T>(items: T[]) => items.slice(((q.page ?? 1) - 1) * 25, (q.page ?? 1) * 25);
  const person = (a: Actor) =>
    get<string, InsightUser>(people, a.userId, () => ({
      userId: a.userId,
      email: a.email,
      balance: a.balance,
      plans: [],
      totals: zero(),
    }));
  const match = (r: Pick<Job, "provider" | "kind" | "model" | "status" | "providerAccountId">) =>
    (!q.provider || r.provider === q.provider) &&
    (!q.providerAccountId || r.providerAccountId === q.providerAccountId) &&
    (!q.kind || r.kind === q.kind) &&
    (!q.model || r.model === q.model) &&
    (!q.status || r.status === q.status);
  function record(date: string, r: InsightTotals, target: InsightTotals) {
    add(totals, r);
    add(target, r);
    if (overall || detail) add(get(daily, date, zero), r);
  }
  function breakdown(
    j: Pick<Job, "provider" | "model" | "providerAccountId" | "kind">,
    r: InsightTotals,
    userId?: string,
  ) {
    add(bucket(providers, j.provider, userId).totals, r);
    add(bucket(accounts, j.providerAccountId, userId).totals, r);
    add(bucket(models, j.model, userId).totals, r);
    add(bucket(kinds, j.kind, userId).totals, r);
  }

  for (const j of data.jobs) {
    if (!match(j) || (q.plan && q.plan !== j.plan)) continue;
    const chat = j.kind === "agent.chat.v1";
    const parts = priceParts(j, lots.get(j.jobId) ?? [], sales);
    const residual = blank("uncharged");
    const returnedOnly = (p: Part) => (j.chargedCredits ?? 0) > j.adjustedCredits && !p.credits;
    const included = parts.filter((p) => matchesPart(q, p) && (!(q.channel || q.funding) || !returnedOnly(p)));
    const row = zero();
    const trace: InsightDetail["jobs"][number]["calls"] = [];
    let visible = false;
    // Mốc tạo quyết định kỳ thu credit, mỗi lần gọi chat có kỳ chi riêng.
    function event(at: number, open: boolean, call?: UsageCall) {
      const slices = (!chat || call ? sliceCost(j, parts, residual, call) : []).filter((s) => matchesPart(q, s.part));
      const posted = open ? included : [];
      if (!posted.length && !slices.length) return;
      visible = true;
      const r = zero(),
        grouped = new Map<Group, InsightTotals>();
      const perPart = (p: Part) => {
        const dest = [r];
        if (overall) {
          dest.push(get(grouped, bucket(funding, p.funding, j.userId), zero));
          if (p.channel) dest.push(get(grouped, bucket(channels, p.channel), zero));
        }
        return dest;
      };
      for (const p of posted) {
        if (returnedOnly(p)) credit(r, p);
        else for (const t of perPart(p)) credit(t, p);
      }
      for (const s of slices) {
        for (const t of perPart(s.part)) {
          t.cost += s.cost;
          if (j.plan === "free") t.freeCost += s.cost;
          if (s.part.funding === "gift" || s.part.funding === "trial") t.subsidy += s.cost;
          if (s.part.funding === "uncharged") t.unchargedCost += s.cost;
          t[s.estimated ? "estimated" : "confirmed"] += s.cost;
          t.pending += s.reserve;
          t.running = Number(s.running);
          t.missing = Number(s.missing);
        }
      }
      for (const t of [r, ...grouped.values()]) {
        if (open) {
          t.requests = 1;
          t[chat ? "chat" : "media"] = 1;
          t.succeeded = Number(j.status === "succeeded");
          t.failed = Number(j.status === "failed");
        }
        if (!open && j.chargedCredits === null && call?.billed) t.unknownRevenue = 1;
        t.calls = call ? 1 : chat ? 0 : j.submitted;
        t.tokens = call ? call.input + call.output : 0;
      }
      if (detail && call) trace.push({ ...call, estimated: !!call.estimated, billed: !!call.billed, cost: r.cost });
      for (const [g, t] of grouped) add(g.totals, t);
      record(day(at), r, person(j).totals);
      add(row, r);
    }
    const opened = j.createdAt >= data.start && j.createdAt < data.end;
    if (opened) event(j.createdAt, true);
    if (chat) for (const call of calls.get(j.jobId) ?? []) event(call.at, false, call);
    if (!visible) continue;
    const user = person(j);
    if (!user.plans.includes(j.plan)) user.plans.push(j.plan);
    if (overall) {
      add(bucket(plans, j.plan, j.userId).totals, row);
      breakdown(j, row, j.userId);
    }
    if (detail && residual.cost > 0 && matchesPart(q, residual)) {
      const target = included.find((p) => p.funding === "uncharged" && p.lotId === "—");
      if (target) target.cost += residual.cost;
      else included.push(residual);
    }
    if (detail)
      jobs.push({
        jobId: j.jobId,
        createdAt: j.createdAt,
        kind: j.kind,
        status: j.status,
        provider: j.provider,
        model: j.model,
        plan: j.plan,
        unit: j.unit,
        units: j.units,
        calls: trace,
        lots: opened ? included : included.map((p) => ({ ...p, credits: 0, revenue: 0, fee: 0 })),
        totals: finish(row, false),
      });
  }

  if (!technical)
    for (const s of data.sales) {
      if (s.kind === "gift" || s.at < data.start || s.at >= data.end || (q.channel && s.channel !== q.channel))
        continue;
      if (!s.userId && (!overall || q.search || q.userId)) continue;
      const order = priceOrder(s),
        r = zero();
      r.orders = 1;
      r.gross = order.gross ?? 0;
      r.refund = order.refund;
      r.cashFee = order.fee ?? 0;
      r.incompleteOrders = Number(order.gross === null || order.fee === null);
      r.estimatedOrders = Number(order.estimated);
      if (detail) orders.push(order);
      record(day(s.at), r, s.userId ? person({ ...s, userId: s.userId }).totals : unattributed);
      if (overall) {
        const g = bucket(channels, s.channel, s.userId ?? undefined);
        add(g.totals, r);
        g[s.currency === "VND" ? "vnd" : "usdCents"] += s.amountMinor;
      }
    }

  if (overall && !q.userId && !q.search && !q.channel && !q.plan && !q.funding)
    for (const test of data.internal) {
      if (!match(test)) continue;
      const r = zero();
      r.calls = test.calls;
      r.tokens = test.tokens;
      r.confirmed = test.actualMicros ?? 0;
      r.estimated = test.actualMicros === null ? (test.estimatedMicros ?? 0) : 0;
      r.cost = r.confirmed + r.estimated;
      r.pending = test.pending;
      r.running = Number(test.pending > 0 || test.status === "running" || test.status === "waiting");
      r.missing = Number(!r.running && test.actualMicros === null && test.estimatedMicros === null);
      record(day(test.createdAt), r, internal);
      breakdown(test, r);
    }

  const items = Array.from(people.values());
  for (const p of items) finish(p.totals, !technical);
  finish(totals, !technical);
  const series = Array.from(daily, ([day, t]) => ({ day, totals: finish(t, !technical) })).sort((a, b) =>
    a.day.localeCompare(b.day),
  );
  if (overall)
    return InsightOverview.parse({
      environment: env.POLAR_ENVIRONMENT,
      users: items.length,
      totals,
      daily: series,
      active: items.filter((p) => p.totals.requests || p.totals.calls).length,
      buyers: items.filter((p) => p.totals.orders).length,
      internal: finish(internal),
      unattributed: finish(unattributed),
      plans: groups(plans),
      funding: groups(funding),
      channels: groups(channels, !technical),
      providers: groups(providers),
      models: groups(models),
      kinds: groups(kinds),
      accounts: groups(accounts),
    });
  if (detail) {
    const user = people.get(q.userId!);
    if (!user) throw notFound("người dùng trong kỳ");
    return InsightDetail.parse({
      user,
      daily: series,
      jobs: page(jobs),
      jobCount: jobs.length,
      orders: page(orders),
      orderCount: orders.length,
    });
  }
  const sort = q.sort ?? "profit",
    dir = q.direction === "desc" ? -1 : 1;
  items.sort((a, b) => {
    const x = a.totals[sort],
      y = b.totals[sort];
    return (
      (x === null || y === null ? Number(x === null) - Number(y === null) : dir * (x - y)) ||
      a.userId.localeCompare(b.userId)
    );
  });
  if (mode === "export") return { csv: exportUsers(items) };
  return InsightUsers.parse({ total: items.length, items: page(items), totals });
}

function exportUsers(items: InsightUser[]) {
  const header = [
    "Người dùng",
    "Email",
    "Gói lúc dùng",
    "Yêu cầu",
    "Thành công",
    "Lỗi",
    "Lần gọi",
    "Token",
    "Credit",
    "Đơn",
    "Tiền bán",
    "Hoàn tiền",
    "Phí bán",
    "Thực thu",
    "Doanh thu phân bổ",
    "Phí phân bổ",
    "Vốn xác định",
    "Vốn ước tính",
    "Vốn Free",
    "Tài trợ",
    "Không thu",
    "Chờ",
    "Thiếu vốn",
    "Thiếu doanh thu",
    "Thiếu phí",
    "Đơn thiếu số",
    "Phí tạm tính",
    "Lãi sử dụng",
    "Thực thu trừ vốn",
  ];
  const lines = items.map(({ userId, email, plans, totals: t }) => [
    userId,
    email,
    plans.join(" / "),
    t.requests,
    t.succeeded,
    t.failed,
    t.calls,
    t.tokens,
    t.credits,
    t.orders,
    t.gross,
    t.refund,
    t.cashFee,
    t.net,
    t.revenue,
    t.fee,
    t.confirmed,
    t.estimated,
    t.freeCost,
    t.subsidy,
    t.unchargedCost,
    t.pending,
    t.missing,
    t.unknownRevenue,
    t.unknownFees,
    t.incompleteOrders,
    t.estimatedFees + t.estimatedOrders,
    t.profit,
    t.afterCost,
  ]);
  return [header.map((s, i) => ((i >= 10 && i <= 21) || i >= 27 ? s + " (µUSD)" : s)), ...lines]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}
