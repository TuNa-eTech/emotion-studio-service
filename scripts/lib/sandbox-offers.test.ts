import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { environmentFor } from "../../config/environments.ts";
import { ensureSandboxOffer } from "./sandbox-offers.ts";

const now = "2026-12-26T00:00:00Z";
const app = { id: crypto.randomUUID(), slug: "emotion-studio", name: "Emotion Studio", tagline: "", createdAt: now };
const pro = { id: crypto.randomUUID(), name: "Pro", interval: "month", unitCents: 999 };
const topUp = { id: crypto.randomUUID(), name: "Nạp", interval: null, unitCents: 100 };
const draft = {
  id: crypto.randomUUID(),
  version: 1,
  revision: 1,
  status: "draft",
  environment: "sandbox",
  unbound: false,
  links: [],
  createdAt: now,
  updatedBy: "local",
  reason: "Mặc định",
  publishedBy: null,
  publishedAt: null,
  values: {
    proPriceCents: 999,
    proCredits: 2_800_000,
    minTopUpUsd: 5,
    maxTopUpUsd: 1000,
    creditsPerUsd: 200_000,
    feeEstimateBps: 650,
    feeEstimateFixedCents: 50,
    proProductId: null,
    topUpProductId: null,
  },
};
const mapped = { ...draft, revision: 2, values: { ...draft.values, proProductId: pro.id, topUpProductId: topUp.id } };
const published = { ...mapped, status: "published", publishedAt: now, publishedBy: "local" };
const overview = {
  environment: "sandbox",
  provider: "polar",
  providerName: "Polar",
  organizationId: environmentFor("development").polar.organizationId,
  selling: false,
  salesEnabled: false,
  allowedByConfig: true,
  apiTokenSet: true,
  webhookSecretSet: true,
  ledgerReady: true,
  pendingEvents: 0,
  openIssues: 0,
  lastReconciledAt: null,
  published: null,
};
const ready = { ...overview, published, salesEnabled: true, selling: true };
const check = { provider: "polar", ok: true, checkedAt: now, problems: [] };
const base = "/apps/emotion-studio/billing";
const path = `${base}/offers/${draft.id}`;

function mockCms(t: TestContext, ...responses: unknown[]) {
  const calls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const prefix = "http://localhost:5473/api";
    calls.push(`${init.method} ${url.slice(prefix.length)}`);
    assert.ok(url.startsWith(prefix + "/"));
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    if (init.body) bodies.push(JSON.parse(String(init.body)));
    const data = responses.shift();
    return data instanceof Response ? data : Response.json(data);
  });
  t.after(() => assert.equal(responses.length, 0));
  return { calls, bodies };
}

test("tạo ứng dụng, gắn sản phẩm, đối chiếu, công bố đúng revision và mở bán local", async (t) => {
  const { calls, bodies } = mockCms(
    t,
    [],
    app,
    overview,
    [draft],
    [topUp, pro],
    mapped,
    check,
    published,
    { ...overview, published },
    ready,
  );
  await ensureSandboxOffer();
  assert.deepEqual(calls, [
    "GET /apps",
    "POST /apps",
    `GET ${base}/overview`,
    `POST ${base}/offers/init`,
    `GET ${base}/providers/polar/products`,
    `PATCH ${path}`,
    `POST ${path}/check`,
    `POST ${path}/publish`,
    `GET ${base}/overview`,
    `PUT ${base}/sales`,
  ]);
  assert.equal(bodies[0]?.slug, app.slug);
  assert.equal(bodies[1]?.revision, 1);
  assert.deepEqual(bodies[1]?.values, mapped.values);
  assert.equal(bodies[2]?.revision, 2);
  assert.equal(bodies[3]?.enabled, true);
});

test("chạy lại chỉ đối chiếu bản đang bán", async (t) => {
  const { calls } = mockCms(t, [app], ready, check);
  await ensureSandboxOffer();
  assert.deepEqual(calls, ["GET /apps", `GET ${base}/overview`, `POST ${path}/check`]);
});

test("tiếp tục sau công bố khi chưa mở bán", async (t) => {
  const { calls } = mockCms(t, [app], { ...overview, published }, check, ready);
  await ensureSandboxOffer();
  assert.equal(calls.at(-1), `PUT ${base}/sales`);
});

for (const change of [{ environment: "production" }, { organizationId: crypto.randomUUID() }, { ledgerReady: false }]) {
  test(`dừng trước mọi thao tác thanh toán khi sai ${Object.keys(change)[0]}`, async (t) => {
    const { calls } = mockCms(t, [app], { ...overview, ...change });
    await assert.rejects(ensureSandboxOffer, /Sandbox/);
    assert.equal(calls.length, 2);
  });
}

test("không sửa bản có giá khác", async (t) => {
  mockCms(t, [app], overview, [{ ...draft, values: { ...draft.values, proPriceCents: 1099 } }]);
  await assert.rejects(ensureSandboxOffer, /mặc định/);
});

test("không tự chọn khi trùng giá", async (t) => {
  mockCms(t, [app], overview, [draft], [pro, topUp, { ...pro, id: crypto.randomUUID() }]);
  await assert.rejects(ensureSandboxOffer, /đúng một sản phẩm/);
});

test("không thay mã sản phẩm đã gắn", async (t) => {
  mockCms(t, [app], overview, [mapped], [{ ...pro, id: crypto.randomUUID() }, topUp]);
  await assert.rejects(ensureSandboxOffer, /không khớp/);
});

test("bản đã gắn sản phẩm vẫn phải qua đối chiếu", async (t) => {
  const { calls } = mockCms(t, [app], overview, [mapped], [pro, topUp], { ...check, ok: false });
  await assert.rejects(ensureSandboxOffer, /Đối chiếu/);
  assert.equal(calls.at(-1), `POST ${path}/check`);
});

test("không in nội dung phản hồi lỗi", async (t) => {
  mockCms(t, new Response("private", { status: 403 }));
  await assert.rejects(ensureSandboxOffer, { message: /^(?!.*private).*HTTP 403/ });
});

test("kiểm tra lại tổ chức sau công bố trước khi mở bán", async (t) => {
  const changed = { ...overview, published, organizationId: crypto.randomUUID() };
  const { calls } = mockCms(t, [app], overview, [mapped], [pro, topUp], check, published, changed);
  await assert.rejects(ensureSandboxOffer, /tổ chức/);
  assert.equal(calls.at(-1), `GET ${base}/overview`);
});

test("không báo thành công nếu API chưa sẵn sàng bán", async (t) => {
  mockCms(t, [app], { ...overview, published }, check, { ...ready, selling: false });
  await assert.rejects(ensureSandboxOffer, /Chưa mở bán/);
});
