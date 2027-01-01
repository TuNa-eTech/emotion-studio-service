// Chỉ chạy với D1 local mới đã nạp reportFixture, Chrome và Playwright.
const { chromium } = require("playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const dir = process.env.CMS_SHOTS;
const origin = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 600));
const root = origin + "/apps/p8-report/reports";
const url = (filter) =>
  root + "?tab=usage&filter=" + encodeURIComponent(JSON.stringify({ from: "2026-01-01", to: "2026-02-28", ...filter }));
async function run() {
  const browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(12000);
  p.on("dialog", (d) => d.accept());
  const see = (text) => p.getByText(text, { exact: false }).first().waitFor();
  const btn = (name) => p.getByRole("button", { name, exact: true }).click();
  const tab = (name) => p.getByRole("link", { name, exact: true }).first().click();
  const shot = async (name) => {
    await p.evaluate(() => document.fonts.ready);
    const overflow = await p.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".reports input,.reports button,.reports select,.reports textarea,.reports summary,.reports dd",
        ),
      ]
        .filter((n) => n.getBoundingClientRect().right > innerWidth + 1)
        .map((n) => n.tagName),
    );
    assert.deepEqual(overflow, []);
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      await p.screenshot({ path: dir + "/" + name + ".png", fullPage: true });
    }
  };
  try {
    await p.goto(origin + "/apps/review-trace/ai?tab=jobs");
    const jobs = p.locator("section").filter({ has: p.getByRole("heading", { name: "Tác vụ và đối soát" }) });
    await jobs.getByRole("combobox", { name: "Trạng thái" }).selectOption("failed");
    await p.locator("main summary").first().press("Enter");
    await tab("Lịch sử chi phí tác vụ");
    await see("Tác vụ 70700000-0000-4000-8000-000000000010 / failed");
    await see("Thiếu vốn");
    assert.equal(new URL(p.url()).pathname, "/apps/review-trace/reports");
    await shot("missing");
    await tab("Dịch vụ AI");
    await tab("Ví credit");
    await see("Tra cứu ví");
    await tab("Thanh toán");
    await see("Đang đóng bán");
    await tab("Báo cáo AI");
    await see("Chi phí và lợi nhuận");
    await p.goto(url({}));
    await see("10,630 USD");
    await see("238 tác vụ");
    await shot("both");
    await see("238 thành công");
    await see("25 thành công");
    await p.getByRole("group", { name: "So sánh theo" }).getByRole("button", { name: "Người dùng" }).press("Enter");
    await p.getByRole("button", { name: "u8", exact: true }).waitFor();
    await p.getByRole("group", { name: "So sánh theo" }).getByRole("button", { name: "Dịch vụ" }).click();
    await btn("mock");
    await see("238 tác vụ");
    await p.setViewportSize({ width: 375, height: 760 });
    await btn("Model");
    await p.getByRole("button", { name: "clip", exact: true }).scrollIntoViewIfNeeded();
    await shot("comparison-mobile");
    await btn("clip");
    await see("33 tác vụ");
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(url({}));
    await see("238 tác vụ");
    const [file] = await Promise.all([p.waitForEvent("download"), btn("Xuất CSV toàn kỳ")]);
    assert.equal(fs.readFileSync(await file.path(), "utf8").match(/"job-/g).length, 238);
    await btn("Trang sau");
    await see("Trang 2");
    await p.locator("form summary").press("Enter");
    await p.locator('[name="model"]').fill("clip");
    await btn("Áp dụng bộ lọc");
    await see("33 tác vụ");
    await p.locator('[name="to"]').fill("2026-01-31");
    await btn("Áp dụng");
    await see("4,574 USD");
    await shot("jan");
    await tab("Đơn thanh toán");
    await see("7,910 USD");
    await see("0,664 USD");
    await shot("jan-cash");
    await p.goto(url({}));
    await see("238 tác vụ");
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForFunction(() => scrollY > 200);
    await p.goto(url({ from: "2026-02-01" }));
    await see("6,056 USD");
    await p.goto(url({ jobId: "job-14" }));
    await see("Lô extra");
    await see("Lô jan");
    await shot("trace");
    await p.setViewportSize({ width: 375, height: 760 });
    await shot("mobile");
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForFunction(() => scrollY > 200);
    await tab("Đơn thanh toán");
    await see("3 đơn thanh toán");
    await shot("orders");
    await tab("Nhu cầu Pro");
    await see("Mua Pro lần đầu");
    await see("Hành trình Pro");
    await see("Môi trường thử");
    await see("Hiệu quả tạo nội dung");
    await see("Mô phỏng");
    await p.locator('[name="observeThrough"]').fill("2026-03-01");
    await btn("Áp dụng");
    await see("2026-03-01 23:59:59");
    await shot("adoption");
    await p.setViewportSize({ width: 1440, height: 900 });
    await shot("adoption-wide");
    await p.setViewportSize({ width: 375, height: 760 });
    await tab("Cảnh báo");
    await p.locator('[name="limit"]').fill("5.15");
    await p.locator('[name="cycle"]').selectOption("month");
    await btn("Lưu ngưỡng");
    await see("2026-02");
    await shot("alerts");
    await tab("Xem tác vụ");
    await see("6,056 USD");
    await tab("Đối soát");
    await p
      .locator("textarea")
      .fill([1, 2, 3].map((i) => ["mock", "acc", "ext-" + i, "job-" + i, "0.38", "test"].join("\t")).join("\n"));
    await p.locator('[name="reason"]').fill("Đối soát thử");
    await btn("Xem trước");
    await see("Đã kiểm tra 3");
    await shot("preview");
    await btn("Xác nhận dòng khớp");
    await see("Đã ghi 3");
    await p.goto(url({ to: "2026-01-31" }));
    await see("4,454 USD");
    await shot("adjusted");
    await p.goto(url({ model: "empty" }));
    await see("Chưa có tác vụ ảnh, video hoặc âm thanh.");
    await shot("empty");
    await p.route("**/reports/query", async (r) => {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      await r.fulfill({ status: 503, json: { error: { code: "service_paused", message: "Thử lại sau" } } });
    });
    await p.goto(url({}));
    await see("Đang tải");
    await shot("loading");
    await see("Thử lại sau");
    await shot("error");
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: [] }));
    await p.reload();
    await see("Bạn chưa có quyền");
    await shot("denied");
    console.log("Passed");
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
