// Chỉ chạy với CMS local, DEV_STATE_DIR riêng, không có khóa API Polar.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const cms = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 500));
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [375, 1366]) {
    const slug = "draft-" + crypto.randomUUID();
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(12000);
    const api = cms + "/api/apps/" + slug + "/billing/";
    const app = await page.request.post(cms + "/api/apps", {
      data: { slug, name: "Ứng dụng thử", tagline: "" },
      maxRedirects: 0,
    });
    assert.equal(app.status(), 201);
    const overview = await (await page.request.get(api + "overview", { maxRedirects: 0 })).json();
    assert.equal(overview.apiTokenSet, false);
    assert.equal(overview.selling, false);
    const blocked = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== cms ||
        /\/billing\/(?:providers\/.*|sales|reconcile|.*\/(check|publish))$/.test(url.pathname)
      ) {
        blocked.push(url.pathname);
        return route.abort();
      }
      return route.continue();
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = async () => {
      await page.goto(cms + "/apps/" + slug + "/billing");
      await button("Bật bán trong ứng dụng").waitFor();
      assert(await button("Bật bán trong ứng dụng").isDisabled());
      await button("Bảng giá").click();
      await page.getByText("Chưa kết nối cổng thanh toán nào.", { exact: false }).waitFor();
    };
    await open();
    await button("Tạo bản nháp mặc định").click();
    const edit = page.getByText("Sửa bản nháp", { exact: true }).first();
    await edit.focus();
    await page.keyboard.press("Enter");
    const inputs = {
      proPriceCents: "14.25",
      proCredits: "3000000",
      creditsPerUsd: "220000",
      minTopUpUsd: "8",
      maxTopUpUsd: "120",
      feeEstimateBps: "5.15",
      feeEstimateFixedCents: "0.25",
      reason: "Điều chỉnh giá thử",
    };
    for (const [name, value] of Object.entries(inputs)) await page.locator('input[name="' + name + '"]').fill(value);
    const save = button("Lưu bản nháp");
    await save.scrollIntoViewIfNeeded();
    assert(await save.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1));
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth && (innerWidth > 500 || scrollY > 0),
      ),
    );
    if (process.env.SHOTS) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.screenshot({ path: process.env.SHOTS + "/draft" + width + ".png", fullPage: true });
    }
    await save.click();
    await page.getByText("Lần sửa 2", { exact: false }).waitFor();
    await open();
    await edit.click();
    await page.getByLabel("Lưu thành phiên bản mới").check();
    await page.getByLabel("Lý do").fill("Sao chép giá");
    await button("Tạo bản nháp").click();
    await page.getByText("v2 / Bản nháp", { exact: false }).waitFor();
    const rows = await (await page.request.get(api + "offers", { maxRedirects: 0 })).json();
    assert.deepEqual(
      rows.map((row) => row.revision),
      [1, 2],
    );
    for (const row of rows) {
      assert(row.unbound);
      assert.deepEqual(row.values, {
        proPriceCents: 1425,
        proCredits: 3000000,
        creditsPerUsd: 220000,
        minTopUpUsd: 8,
        maxTopUpUsd: 120,
        feeEstimateBps: 515,
        feeEstimateFixedCents: 25,
        proProductId: null,
        topUpProductId: null,
      });
    }
    assert.equal(await button("Đối chiếu bản đã lưu với Polar").count(), 0);
    await button("Đối soát").click();
    assert(await button("Đọc trang tiếp theo").isDisabled());
    assert.deepEqual(blocked, []);
    console.log(width, "passed");
    await page.close();
  }
} finally {
  await browser.close();
}
