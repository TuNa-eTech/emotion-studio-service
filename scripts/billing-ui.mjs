// Chạy với Playwright cục bộ và pnpm dev ở DEV_PORT_OFFSET=500. Không gửi yêu cầu đến cổng thanh toán nào.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const offset = Number(process.env.DEV_PORT_OFFSET ?? 500);
const landing = "http://localhost:" + (4321 + offset),
  cms = "http://localhost:" + (5173 + offset);
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "chrome" });
const id = "12345678-1234-4123-a123-123456789012",
  now = "2026-01-01T00:00:00.000Z";
const user = { id, name: "Studio Tester", email: "tester@example.test", createdAt: now };
const offer = {
  id,
  version: 1,
  unbound: false,
  revision: 1,
  status: "draft",
  environment: "sandbox",
  values: {
    proProductId: id,
    topUpProductId: null,
    proPriceCents: 999,
    proCredits: 2800000,
    creditsPerUsd: 200000,
    minTopUpUsd: 5,
    maxTopUpUsd: 100,
    feeEstimateBps: 650,
    feeEstimateFixedCents: 40,
  },
  updatedBy: "tester",
  reason: "Kiểm thử",
  publishedBy: null,
  publishedAt: null,
  createdAt: now,
  links: [
    {
      provider: "dodo",
      proProductId: "pdt_pro",
      topUpProductId: "pdt_topup",
      feeEstimateBps: 600,
      feeEstimateFixedCents: 40,
      checkedAt: now,
    },
  ],
};
const overview = {
  environment: "sandbox",
  provider: "polar",
  providerName: "Polar",
  organizationId: "local",
  selling: false,
  allowedByConfig: true,
  apiTokenSet: true,
  webhookSecretSet: false,
  ledgerReady: true,
  salesEnabled: false,
  published: null,
  pendingEvents: 0,
  openIssues: 0,
  lastReconciledAt: null,
};
const polarCard = {
  id: "polar",
  name: "Polar",
  environment: "sandbox",
  state: "incomplete",
  selected: true,
  missing: ["webhook", "offer"],
  keySource: "worker",
  accountId: "local",
  fingerprint: null,
  webhookUrl: "https://api.example.test/v1/webhooks/polar",
  webhookReachable: true,
  changedBy: null,
  changedAt: null,
  liveSubscriptions: 3,
  orders: 5,
  pendingEvents: 0,
  lastEventAt: now,
  lastReconciledAt: now,
};
const dodoCard = {
  ...polarCard,
  id: "dodo",
  name: "Dodo Payments",
  state: "disconnected",
  selected: false,
  missing: ["key", "webhook", "offer"],
  keySource: "cms",
  accountId: null,
  webhookUrl: "https://api.example.test/v1/webhooks/dodo",
  liveSubscriptions: 0,
  orders: 0,
  lastEventAt: null,
  lastReconciledAt: null,
};
const products = [{ id, name: "Pro", interval: "month", unitCents: 999 }];
const order = {
  id,
  provider: "dodo",
  polarOrderId: id,
  kind: "pro",
  billingReason: "purchase",
  status: "paid",
  fulfillment: "granted",
  user,
  currency: "usd",
  subtotalCents: 999,
  discountCents: 0,
  netCents: 999,
  taxCents: 0,
  totalCents: 999,
  refundedCents: 0,
  feeCents: null,
  estimatedFeeCents: 100,
  units: 1,
  credits: 2800000,
  offerVersion: 1,
  periodStart: now,
  periodEnd: null,
  paidAt: now,
  createdAt: now,
  adjustments: [],
  reversedCredits: 0,
  unrecoveredCredits: 0,
  fees: [],
  issues: [],
  lot: null,
};
try {
  for (const width of [390, 1366]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(15000);
    page.on("pageerror", () => assert.fail("Lỗi trang"));
    let interruption = true,
      firstKey,
      status = "processing",
      plan = "pro",
      enabled = true,
      roles = ["view", "review", "edit", "secrets", "publish"],
      guest = false,
      failed = false,
      posts = 0,
      leaked = false,
      redirected = false,
      cards = [polarCard, dodoCard];
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const has = (text) => page.getByText(text).first().waitFor();
    const shot = async (name) => {
      await page.evaluate(() => {
        window.scrollTo({ top: 0, behavior: "instant" });
        return document.fonts.ready;
      });
      assert(
        await page.evaluate(() => {
          const side = document.querySelector("aside.sticky")?.getBoundingClientRect();
          const top = document.querySelector("header.sticky")?.getBoundingClientRect();
          return !side || !top || side.right <= top.left;
        }),
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.SHOTS)
        await page.screenshot({ path: process.env.SHOTS + "/" + name + width + ".png", fullPage: true });
    };
    await page.route("**/*", async (r) => {
      const req = r.request(),
        u = new URL(req.url()),
        path = u.pathname;
      if (req.headers().referer?.includes("customer_session_token")) leaked = true;
      if (u.hostname !== "localhost") {
        redirected = u.hostname === "test.checkout.dodopayments.com";
        return redirected ? r.fulfill({ contentType: "text/html", body: "<p>Local</p>" }) : r.abort();
      }
      if (path.startsWith("/v1/")) {
        const headers = {
          "access-control-allow-origin": landing,
          "access-control-allow-credentials": "true",
          "access-control-allow-headers": "content-type",
          "access-control-allow-methods": "POST,GET,OPTIONS",
        };
        if (req.method() === "OPTIONS") return r.fulfill({ headers, status: 204 });
        const send = (json, status = 200) => r.fulfill({ headers, json, status });
        if (guest) return send({}, 401);
        if (failed) return r.abort();
        if (path === "/v1/me") return send(user);
        if (path.endsWith("/entitlement"))
          return send({ active: plan === "pro", plan: plan === "pro" ? plan : null, expiresAt: null });
        if (path.endsWith("/credits")) return send({ balance: 200 });
        if (path.endsWith("/access"))
          return send({
            plan,
            enabled: true,
            availableCredits: 200,
            periodCredits: 100,
            topUpCredits: 100,
            manualCredits: 0,
            expiredCredits: 0,
            lockedCredits: 0,
            heldCredits: 0,
            periodEnd: null,
            quotas: [],
          });
        if (path.endsWith("/offers") || path.endsWith("/checkouts") || path.endsWith("/portal"))
          assert.equal(u.searchParams.get("providers"), "polar,dodo");
        if (path.endsWith("/offers"))
          return send({
            enabled,
            provider: "dodo",
            providerName: "Dodo Payments",
            currency: "usd",
            proPriceCents: 999,
            proCredits: 2800000,
            minTopUpUsd: 5,
            maxTopUpUsd: 50,
            creditsPerUsd: 200000,
          });
        if (path.endsWith("/" + id))
          return send({ id, status, kind: "pro", credits: status === "paid" ? 2800000 : null });
        if (path.endsWith("/checkouts")) {
          posts++;
          assert.equal(req.postDataJSON().units, 7);
          if (interruption) {
            interruption = false;
            firstKey = req.postDataJSON().requestKey;
            return r.abort();
          }
          assert.equal(req.postDataJSON().requestKey, firstKey);
          return send({ id, provider: "dodo", url: "https://test.checkout.dodopayments.com/session/local" });
        }
        if (path.endsWith("/portal")) return send({ provider: "dodo", url: "https://dodopayments.com.invalid/" });
        return send([]);
      }
      if (path === "/api/apps/second")
        return r.fulfill({ json: { id, name: "Second", slug: "second", tagline: "Local test", createdAt: now } });
      if (path === "/api/apps/second/ai/permissions") return r.fulfill({ json: [] });
      if (path.endsWith("/ai/permissions")) return r.fulfill({ json: roles });
      if (path.startsWith("/api/") && path.includes("/billing/")) {
        const key = path.split("/billing/")[1];
        const data = {
          ["offers/" + id]: offer,
          overview,
          offers: [offer],
          providers: cards,
          "providers/polar/products": products,
          "providers/dodo/products": [{ ...products[0], id: "pdt_pro" }, { id: "pdt_topup", name: "Nạp thêm", interval: null, unitCents: 100 }],
          orders: { items: [order], next: null },
          ["orders/" + id]: order,
          ["offers/" + id + "/check"]: { provider: "polar", ok: true, checkedAt: now, problems: [] },
          reconcile: { scanned: 1, processed: 1, changed: 0, done: true },
        };
        return r.fulfill({ json: data[key] ?? [] });
      }
      return r.continue();
    });
    const profile = landing + "/profile/";
    await page.goto(profile + "?customer_session_token=test&status=paid&checkout=" + id + "#test");
    await has("Confirming payment");
    assert.equal(page.url(), profile);
    assert.equal(leaked, false);
    assert.equal(posts, 0);
    await page.reload();
    await has("Confirming payment");
    status = "paid";
    await btn("Check payment").click();
    await has("Payment confirmed");
    await shot("pro");
    await btn("Manage billing").click();
    await has("Couldn’t open the billing page");
    assert.equal(page.url(), profile);
    const input = page.getByRole("spinbutton");
    await input.fill("4");
    await btn("Continue to Dodo Payments").click();
    assert.equal(posts, 0);
    await input.fill("7");
    await input.press("Tab");
    await page.keyboard.press("Enter");
    await btn("Check checkout").click();
    await btn("Resume top-up ($7 USD)").waitFor();
    assert.equal(posts, 1);
    await btn("Resume top-up ($7 USD)").click();
    await page.waitForURL("https://test.checkout.dodopayments.com/**", { timeout: 5000 });
    assert.equal(posts, 2);
    assert(redirected);
    await page.goto(profile);
    await has("Payment confirmed");
    assert.equal(posts, 2);
    plan = "free";
    await page.reload();
    await btn("Upgrade to Pro").waitFor();
    await shot("free");
    enabled = false;
    await page.reload();
    await has("New purchases are paused");
    assert.equal(await btn("Upgrade to Pro").count(), 0);
    guest = true;
    await page.reload();
    await has("Sign in to see");
    guest = false;
    failed = true;
    await page.reload();
    await has("We couldn’t load");
    failed = false;
    await btn("Try again").click();
    await has("New purchases are paused");
    await page.goto(cms + "/apps/emotion-studio/billing");
    await has("Chưa công bố");
    assert(await btn("Bật bán trong ứng dụng").isDisabled());
    await shot("overview");
    // Nối Dodo: dán khóa, khóa không còn trên màn hình, rồi chuyển bán sang Dodo.
    await btn("Cổng thanh toán").click();
    await has("Chưa kết nối");
    await shot("providers");
    const dodo = page.getByRole("region", { name: "Dodo Payments" });
    await dodo.getByLabel("Khóa API", { exact: true }).fill("dodo_test_ui_only_key");
    await dodo.getByLabel("Lý do").first().fill("Nối Dodo");
    const put = page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith("/billing/providers/dodo/key"));
    const connectedCard = { ...dodoCard, state: "ready", missing: [], accountId: "bus_ui", fingerprint: "••••_key", changedBy: "tester", changedAt: now };
    await page.route("**/billing/providers/dodo/key", (r) => {
      cards = [polarCard, connectedCard];
      return r.fulfill({ json: connectedCard });
    });
    await btn("Kiểm tra và lưu khóa").click();
    assert.deepEqual((await put).postDataJSON(), { apiKey: "dodo_test_ui_only_key", reason: "Nối Dodo" });
    await dodo.getByText("Sẵn sàng").waitFor();
    assert.equal(await page.locator("input[type=password]").evaluateAll((all) => all.some((input) => input.value)), false);
    await btn("Dùng Dodo Payments để bán").click();
    await has("Polar còn 3 thuê bao");
    await shot("switch");
    await dodo.getByLabel("Lý do").last().fill("Bắt đầu bán");
    const swap = page.waitForRequest((r) => r.method() === "PUT" && r.url().endsWith("/billing/active-provider"));
    await page.route("**/billing/active-provider", (r) => {
      cards = [{ ...polarCard, selected: false, state: "serving", missing: ["webhook"] }, { ...connectedCard, selected: true, state: "active" }];
      return r.fulfill({ json: cards });
    });
    await btn("Chuyển sang Dodo Payments").click();
    assert.deepEqual((await swap).postDataJSON(), { provider: "dodo", reason: "Bắt đầu bán" });
    await has("Phục vụ khách cũ");
    await btn("Kiểm tra kết nối Dodo Payments").waitFor();
    cards = [polarCard, connectedCard];
    await page.reload();
    await btn("Bảng giá").click();
    await page.getByText("Sửa giá và sản phẩm").click();
    await btn("Đối chiếu bản đã lưu với Polar").click();
    await btn("Công bố v1").waitFor();
    assert.equal(await page.locator("select[name=proProductId]").inputValue(), id);
    await shot("offer");
    await page.locator("form", { has: btn("Lưu bản nháp") }).getByLabel("Lý do").fill("Kiểm tra mã");
    const patch = page.waitForRequest((r) => r.method() === "PATCH");
    await btn("Lưu bản nháp").click();
    const data = (await patch).postDataJSON();
    assert.deepEqual(data, { values: offer.values, reason: "Kiểm tra mã", revision: 1 });
    await btn("Đơn hàng").click();
    await page.getByText(user.email).first().click();
    await has("Phí Dodo Payments");
    await btn("Đối soát lại đơn").scrollIntoViewIfNeeded();
    assert(await btn("Đối soát lại đơn").evaluate((e) => e.getBoundingClientRect().bottom <= innerHeight + 1));
    await shot("orders");
    await btn("Đối soát").click();
    await has("Chưa có dữ liệu");
    await page.getByLabel("Lý do").fill("Kiểm tra");
    await btn("Đọc trang tiếp theo").click();
    await has("Đã hết trang");
    // Sau khi kết nối, chỉ sao chép và chọn cả hai sản phẩm, không đổi bản cũ.
    const topUpProductId = crypto.randomUUID();
    const unbound = { ...offer, unbound: true, values: { ...offer.values, proProductId: null } };
    await page.route("**/billing/offers", r => r.fulfill({
      json: r.request().method() === "GET" ? [unbound] : { ...offer, values: { ...offer.values, topUpProductId } },
    }));
    await page.route("**/billing/providers/polar/products", r => r.fulfill({ json: [
      { id, name: "Pro", interval: "month", unitCents: 999 },
      { id: topUpProductId, name: "Nạp thêm", interval: null, unitCents: 100 },
    ] }));
    await page.reload();
    await btn("Bảng giá").click();
    await page.getByText("Sao chép và chọn sản phẩm Polar").click();
    assert.equal(await btn("Đối chiếu bản đã lưu với Polar").count(), 0);
    assert.equal(await btn("Lưu bản nháp").count(), 0);
    await page.locator("select[name=proProductId]").selectOption(id);
    await page.locator("select[name=topUpProductId]").selectOption(topUpProductId);
    await page.locator("form", { has: btn("Tạo bản nháp") }).getByLabel("Lý do").fill("Liên kết Polar");
    const copy = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/billing/offers"));
    await btn("Tạo bản nháp").click();
    assert.deepEqual((await copy).postDataJSON(), { values: { ...offer.values, topUpProductId }, reason: "Liên kết Polar" });
    roles = ["view"];
    await page.reload();
    await has("Bạn cần quyền");
    assert.equal(await btn("Đối soát").count(), 0);
    await page.goto(cms + "/apps/second/billing");
    await has("Bạn không có quyền");
    assert.equal(await btn("Bảng giá").count(), 0);
    await page.close();
    console.log(width, "passed");
  }
} finally {
  await browser.close();
}
