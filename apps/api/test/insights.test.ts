import { createAdminApp } from "../src/routes/admin/index.ts";
import { env } from "cloudflare:workers";
import { expect, it, beforeAll } from "vitest";
import type { InsightOverview, InsightDetail, InsightUsers } from "@app-hub/contracts";
import { admin, publicFetch, signIn } from "./helpers.ts";
import { reportFixture } from "./fixtures/report.ts";
import { insightFixture } from "./fixtures/insights.ts";

const root = "/apps/p8-report/reports/";
const period = { from: "2026-01-01", to: "2026-02-28" };
beforeAll(async () => {
  const queries = reportFixture(env.POLAR_ENVIRONMENT, env.POLAR_ORGANIZATION_ID);
  queries.push(...insightFixture());
  await env.DB.batch(queries.map((s) => env.DB.prepare(s)));
});
const overview = (q = {}) => admin<InsightOverview>("POST", root + "overview", { ...period, ...q });
const users = (q = {}) => admin<InsightUsers>("POST", root + "users", { ...period, ...q });
const detail = (userId: string, q = {}) =>
  admin<InsightDetail>("POST", root + "users/detail", { ...period, userId, ...q });

it("không nhận thống kê AI riêng của người dùng kể cả khi đã đăng nhập", async () => {
  const token = await signIn("private-tools@localhost.test");
  const day = new Date().toISOString().slice(0, 10);
  const sent = await publicFetch("/v1/me/apps/p8-report/usage/batches", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify({
      batchId: crypto.randomUUID(),
      day,
      rows: [{ source: "local", provider: "whisper", kind: "transcribe", status: "succeeded", count: 1 }],
    }),
  });
  expect(sent.status).toBe(404);
  expect((await users({ from: day, to: day, search: "private-tools@" })).total).toBe(0);
  expect(await overview()).not.toHaveProperty("desktopUsers");
  const d = await detail("person-1");
  expect(d).not.toHaveProperty("desktop");
  expect(d.user.totals).not.toHaveProperty("desktop");
});

it("bảo toàn giá trị Polar qua nhiều lô, hoàn tiền và tháng", async () => {
  expect((await overview({ userId: "u8" })).totals).toMatchObject({ requests: 238, calls: 238, profit: 10630000 });
  expect((await users({ userId: "u8", from: "2026-02-01" })).totals.profit).toBe(6056000);
  expect((await users({ userId: "u8", to: "2026-01-31" })).totals).toMatchObject({
    profit: 4574000,
    afterCost: 7910000,
  });
  try {
    await env.DB.prepare("update billing_orders set feeCents=120,refundedCents=100 where id='jan'").run();
    expect((await users({ userId: "u8", to: "2026-01-31" })).totals.profit).toBe(3524000);
  } finally {
    await env.DB.prepare("update billing_orders set feeCents=115,refundedCents=0 where id='jan'").run();
  }
});
it("chia vốn theo credit, giữ nguyên giá trị đơn VND, một lượt hỗn hợp chỉ đếm một lần", async () => {
  const d = await detail("person-1");
  expect(d.user.totals).toMatchObject({
    profit: 92000,
    net: 9800000,
    afterCost: 9500000,
    freeCost: 300000,
    subsidy: 180000,
    fee: 8000,
    requests: 1,
    calls: 1,
  });
  expect(d.jobs[0]?.lots).toMatchObject([
    { cost: 180000, funding: "gift" },
    { cost: 120000, funding: "manual" },
  ]);
  expect((await users({ channel: "Đại lý" })).totals).toMatchObject({ profit: 272000, net: 9800000, cost: 120000 });
  expect((await users({ userId: "person-2" })).totals.profit).toBe(-1420000);
  try {
    await env.DB.prepare("update manual_sale_finance set vndPerUsd=null").run();
    expect((await detail("person-1")).user.totals).toMatchObject({
      profit: null,
      net: null,
      incompleteOrders: 1,
      unknownRevenue: 1,
    });
  } finally {
    await env.DB.prepare("update manual_sale_finance set vndPerUsd=25000").run();
  }
});
it("tổng hợp trên 200 tài khoản, tìm toàn kỳ, tách chi phí nội bộ và chat không thu qua tháng", async () => {
  const [r, u] = await Promise.all([overview(), users()]);
  expect(r.users).toBe(206);
  expect(r.totals.cost).toBe(u.totals.cost + 35000);
  expect(r.internal.cost).toBe(35000);
  expect(r.totals.requests).toBe(444);
  expect(u.items).toHaveLength(25);
  expect(u.items[0]?.userId).toBe("person-2");
  expect((await users({ page: 9 })).items).toHaveLength(6);
  expect((await users({ search: "STUDIO205@" })).total).toBe(1);
  const chat = await detail("person-3", { provider: "llm" });
  expect(chat.jobs[0]?.calls).toHaveLength(5);
  expect(chat.user.totals).toMatchObject({
    requests: 1,
    calls: 5,
    unchargedCost: 100000,
    profit: -100000,
    tokens: 550,
    estimated: 20000,
  });
  const feb = await detail("person-3", { from: "2026-02-01" });
  expect(feb.user.totals).toMatchObject({ calls: 1, requests: 0, profit: -20000 });
  expect((await users({ plan: "trial", userId: "person-3" })).totals.requests).toBe(1);
  const file = await admin<{ csv: string }>("POST", root + "users/export", { ...period, page: 4 });
  expect(file.csv.split("\r\n")).toHaveLength(207);
});

it("không gán tiền đang chờ, tách license khỏi credit và không lộ thông tin người nhận", async () => {
  const app = "70700000-0000-4000-8000-000000000008";
  const at = Date.UTC(2026, 2, 4);
  const insert = env.DB
    .prepare(`insert into manual_grants(requestKey,appId,recipientId,receivedAt,email,credits,license,payment,referenceKey,note,actor,createdAt)
  values(?,?,?,?,?,0,'{"plan":"pro"}',?,?, 'lý do nội bộ','nhân sự',?)`);
  for (const [ref, person] of [
    ["license-only", "person-2"],
    ["external-pending", null],
  ] as const) {
    const payment = JSON.stringify({ currency: "USD", amountMinor: 700, channel: "Chuyển khoản", reference: ref });
    await env.DB.batch([
      insert.bind(ref, app, person, person ? at : null, "hidden@localhost.test", payment, ref, at),
      env.DB.prepare(
        "insert into manual_sale_finance(appId,requestKey,feeMinor,revision,actor,updatedAt) values(?,?,0,1,'test',?)",
      ).bind(app, ref, at),
    ]);
  }
  const mar = { from: "2026-03-01", to: "2026-03-31" };
  const r = await overview(mar);
  expect(r.totals).toMatchObject({ profit: 0, net: 14000000, requests: 0, orders: 2 });
  expect(r.unattributed).toMatchObject({ orders: 1, net: 7000000 });
  expect(r.buyers).toBe(1);
  expect((await users(mar)).totals).toMatchObject({ orders: 1, net: 7000000, profit: 0 });
  expect(JSON.stringify(r)).not.toMatch(/hidden@|nhân sự|lý do nội bộ/);
  await env.DB.prepare("update manual_grants set cancelledAt=?,cancelledBy='test' where requestKey='external-pending'")
    .bind(at)
    .run();
  expect((await overview(mar)).totals.orders).toBe(1);
});

it("giữ tổng tiền Polar chưa xác minh, không phân bổ vào lô hoặc xuất thông tin người mua", async () => {
  try {
    await env.DB.prepare("update billing_orders set fulfillment='waiting' where id='jan'").run();
    const all = await overview();
    expect(all.unattributed).toMatchObject({ orders: 1, gross: 9990000 });
    const u = await detail("u8");
    expect(u.orders.map((r) => r.orderId)).not.toContain("jan");
    expect(u.user.totals.profit).toBeNull();
    expect((await overview({ search: "p8@" })).unattributed.orders).toBe(0);
  } finally {
    await env.DB.prepare("update billing_orders set fulfillment='granted' where id='jan'").run();
  }
});

it("phân biệt 0, chưa có giá, dự phòng, phí đã biết và điều chỉnh về muộn", async () => {
  const write = (sql: string) => env.DB.prepare("update provider_calls set " + sql + " where jobId='activity-2'").run();
  const load = async () => (await users({ userId: "person-2", providerAccountId: "images" })).totals;
  try {
    await write("actualMicros=null,closedAt=null");
    expect(await load()).toMatchObject({ running: 1, pending: 1500000, profit: null });
    await write("closedAt=createdAt");
    expect(await load()).toMatchObject({ running: 0, missing: 1, profit: null });
    await write("estimatedMicros=100");
    expect(await load()).toMatchObject({ missing: 0, estimated: 100, profit: -100 });
    await write("actualMicros=0");
    expect(await load()).toMatchObject({ estimated: 0, cost: 0, profit: 0 });
  } finally {
    await write("actualMicros=1420000,estimatedMicros=null,closedAt=createdAt");
  }
});

it("kiểm tra quyền theo ứng dụng, ẩn dữ liệu riêng và ngăn công thức trong CSV", async () => {
  const api = createAdminApp(async () => ({ email: "editor@example.com" }));
  const post = (path: string, app: string, roles: string[]) =>
    api.fetch(
      new Request("https://example.org/api" + root + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...period, userId: "person-2" }),
      }),
      { ...env, AI_ADMIN_GRANTS: JSON.stringify({ "editor@example.com": { [app]: roles } }) },
    );
  const app = "70700000-0000-4000-8000-000000000008";
  for (const route of ["overview", "users", "users/detail", "users/export"]) {
    expect((await post(route, "other", ["view", "review"])).status).toBe(403);
    expect((await post(route, app, ["review"])).status).toBe(403);
  }
  expect((await post("users/export", app, ["view"])).status).toBe(403);
  await admin("POST", root + "users/detail", period, 400);
  await admin("POST", root + "users/detail", { ...period, userId: "unrelated" }, 404);
  try {
    await env.DB.prepare("update user set email='=FORMULA@example.test' where id='person-2'").run();
    const response = await post("users/export", app, ["view", "review"]);
    expect(response.status).toBe(200);
    expect((await response.json<{ csv: string }>()).csv).toContain("'=FORMULA@");
  } finally {
    await env.DB.prepare("update user set email='studio2@localhost.test' where id='person-2'").run();
  }
});

it("không gán lượt cho lô đã trả lại toàn bộ khi một lô khác đủ chi trả", async () => {
  const settle = async (gift: number, sold: number) =>
    env.DB.batch([
      env.DB.prepare("update ai_jobs set chargedCredits=? where id='activity-1'").bind(gift + sold),
      env.DB.prepare(
        "update job_allocations set charged=case when ordinal=0 then ? else ? end where jobId='activity-1'",
      ).bind(gift, sold),
    ]);
  try {
    await settle(50, 0);
    expect((await users({ channel: "Đại lý" })).totals).toMatchObject({ requests: 0, calls: 0, cost: 0, orders: 1 });
    expect((await users({ userId: "person-1" })).totals).toMatchObject({
      requests: 1,
      calls: 1,
      returnedCredits: 50,
      subsidy: 300000,
      profit: -300000,
    });
    expect((await overview({ userId: "person-1" })).funding.find((r) => r.key === "manual")?.totals.requests ?? 0).toBe(
      0,
    );
    await settle(0, 0);
    expect((await users({ userId: "person-1", funding: "uncharged" })).totals).toMatchObject({
      requests: 1,
      unchargedCost: 300000,
      returnedCredits: 100,
    });
  } finally {
    await settle(60, 40);
  }
});

it("đếm đúng từng lần gọi trong lượt chạy thử công cụ, không tính trùng token cache", async () => {
  const at = Date.UTC(2026, 3, 1);
  const checks = [
    { calls: 1, inputTokens: 10, cachedTokens: 3, outputTokens: 12 },
    { calls: 2, inputTokens: 50, outputTokens: 10 },
    { calls: 0, estimated: true },
  ];
  await env.DB.prepare(
    `insert into agent_tests(id,appId,actor,provider,providerAccountId,model,mapping,reservedMicros,costMicros,checks,createdAt,finishedAt)
 values('multi','70700000-0000-4000-8000-000000000008','staff','llm','admin','test','test',0,20000,?,?,?)`,
  )
    .bind(JSON.stringify(checks), at, at + 2000)
    .run();
  const r = await overview({ from: "2026-04-01", to: "2026-04-01" });
  expect(r.internal).toMatchObject({ calls: 3, tokens: 82, estimated: 20000, cost: 20000 });
  expect(r.providers[0]?.totals.calls).toBe(3);
  expect(r.users).toBe(0);
});

it("giữ dự phòng theo nguồn thực giữ, chưa kết luận lãi dù đã biết giá vốn trước khi quyết toán", async () => {
  const setup = async (open: boolean) => {
    await env.DB.batch([
      env.DB.prepare("update ai_jobs set chargedCredits=? where id='activity-2'").bind(open ? null : 100),
      env.DB.prepare("update job_allocations set charged=? where jobId='activity-2'").bind(open ? null : 100),
      env.DB.prepare("update provider_calls set actualMicros=?,closedAt=? where jobId='activity-2'").bind(
        open ? null : 1420000,
        open ? null : 1,
      ),
    ]);
  };
  const get = async () => (await users({ userId: "person-2", funding: "gift" })).totals;
  try {
    await setup(true);
    expect(await get()).toMatchObject({ heldCredits: 100, profit: null, pending: 1500000, running: 1 });
    await env.DB.prepare("update provider_calls set actualMicros=1420000,closedAt=1 where jobId='activity-2'").run();
    expect(await get()).toMatchObject({ profit: null, confirmed: 1420000, heldCredits: 100 });
  } finally {
    await setup(false);
  }
});

it("vẫn đối chiếu được đơn biết ứng dụng nhưng chưa có người mua", async () => {
  try {
    await env.DB.prepare("update billing_orders set userId=null where id='extra'").run();
    const report = await overview({ channel: "Polar · Nạp thêm" });
    expect(report.unattributed.gross).toBe(5000000);
    expect(report.buyers).toBe(0);
    expect((await users({ channel: "Polar · Nạp thêm" })).total).toBe(0);
  } finally {
    await env.DB.prepare("update billing_orders set userId='u8' where id='extra'").run();
  }
});

it("một lượt thiếu chứng từ ở hai lô chỉ cảnh báo một lần cho mỗi chỉ tiêu", async () => {
  try {
    await env.DB.prepare("update credit_lots set sourceKey='legacy:'||id where accountId='acct-1'").run();
    const r = await overview({ userId: "person-1" });
    for (const t of [r.totals, r.funding[0]!.totals]) {
      expect(t).toMatchObject({ requests: 1, calls: 1, unknownRevenue: 1, unknownFees: 1, profit: null });
    }
  } finally {
    await env.DB.prepare(
      "update credit_lots set sourceKey=case when id='sold' then 'manual:11111111-1111-4111-a111-111111111111' else 'grant:1' end where accountId='acct-1'",
    ).run();
  }
});

it("chạy thử bị chặn trước khi gửi không tăng số lần gọi dịch vụ", async () => {
  try {
    await env.DB.prepare("update trial_spend set status='unsubmitted',actualMicros=0 where id='probe'").run();
    expect((await overview()).internal).toMatchObject({ calls: 0, missing: 0, cost: 0 });
  } finally {
    await env.DB.prepare("update trial_spend set status='passed',actualMicros=35000 where id='probe'").run();
  }
});
