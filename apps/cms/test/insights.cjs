// Chỉ đọc Worker local đã nạp reportFixture, reviewTraceFixture và insightFixture. Không dùng tài khoản thật.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const root = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 1700)) + "/apps/p8-report/reports";
const url = (tab, filter = {}) =>
  root +
  "?tab=" +
  tab +
  "&insight=" +
  encodeURIComponent(
    JSON.stringify({
      from: "2026-01-01",
      to: "2026-02-28",
      ...filter,
    }),
  );
async function run() {
  const browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  p.setDefaultTimeout(12000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const button = (name) => p.getByRole("button", { name, exact: true });
  const link = (name) => p.getByRole("link", { name, exact: true });
  const see = (t) => p.getByText(t, { exact: false }).first().waitFor();
  const managedOnly = async () => {
    assert.doesNotMatch(await p.locator(".insights").textContent(), /desktop|byok|khóa cá nhân|agent cá nhân/i);
    assert.equal(await p.locator('.insights option[value="desktop"]').count(), 0);
  };
  const shot = async (name) => {
    await managedOnly();
    await p.evaluate(() => document.fonts.ready);
    const failures = await p.evaluate(() => {
      const out = Array.from(document.querySelectorAll(".reports :is(input,select,button,a,summary,dd,td)"))
        .filter((el) => el.getBoundingClientRect().width > 0)
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 || el.getBoundingClientRect().left < -1)
        .map((el) => el.tagName + " " + el.textContent.slice(0, 40));
      if (document.documentElement.scrollWidth > innerWidth) out.push("viewport");
      return out;
    });
    assert.deepEqual(failures, []);
    if (process.env.CMS_SHOTS) {
      fs.mkdirSync(process.env.CMS_SHOTS, { recursive: true });
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.screenshot({ path: process.env.CMS_SHOTS + "/" + name + ".png", fullPage: true });
    }
  };
  const search = p.getByRole("searchbox", { name: "Email hoặc mã người dùng" });
  try {
    await p.goto(url("overview"));
    await see("Giá vốn theo gói");
    await see("206");
    await see("0,035 USD");
    await see("15,794 USD");
    await see("Dùng thử");
    await shot("business");
    await button("Sử dụng").click();
    await managedOnly();
    const slider = p.getByRole("slider");
    await slider.press("Home");
    assert.equal(await slider.getAttribute("aria-valuetext"), "2026-01-05");
    await button("Ngày sau").click();
    assert.equal(await slider.getAttribute("aria-valuetext"), "2026-01-17");
    await link("Theo người dùng").click();
    await see("206 người dùng trong kỳ");
    assert.equal(await p.locator("tbody tr").count(), 25);
    const first = p.locator("tbody tr").first();
    assert.match(await first.innerText(), /studio2@localhost\.test/);
    assert.match(await first.innerText(), /-1,420 USD/);
    await shot("people");
    await button("Trang sau").click();
    await see("Trang 2 / 9");
    const [file] = await Promise.all([p.waitForEvent("download"), button("Xuất CSV toàn kỳ").click()]);
    const csv = fs.readFileSync(await file.path(), "utf8");
    assert.equal(csv.trim().split(/\r?\n/).length, 207);
    assert.ok(csv.includes("studio205@localhost.test"));
    assert.doesNotMatch(csv, /desktop|byok/i);
    await p.getByRole("combobox", { name: "Sắp xếp theo" }).selectOption("requests");
    await see("Trang 1 / 9");
    assert.match(await first.innerText(), /p8@localhost\.test/);
    assert.equal(await first.locator('td[data-label="Yêu cầu"]').innerText(), "238");
    await search.fill("studio1@localhost.test");
    await button("Áp dụng").click();
    await see("1 người dùng trong kỳ");
    assert.ok(!decodeURIComponent(p.url()).includes("@"));
    assert.match(await first.innerText(), /0,092 USD/);
    await link("studio1@localhost.test").press("Enter");
    await see("Số dư hiện tại");
    await see("1.000 credit");
    await see("Giá vốn gói Free");
    await see("0,180 USD");
    await p.locator("summary").filter({ hasText: "Tạo ảnh" }).click();
    await see("Lô sold");
    await p.locator("summary").filter({ hasText: "Đại lý" }).click();
    await see("25.000");
    await shot("user");
    await link("Danh sách người dùng").click();
    await see("1 người dùng trong kỳ");
    assert.equal(await search.inputValue(), "studio1@localhost.test");
    await p.getByRole("combobox", { name: "Gói khi dùng" }).selectOption("free");
    await p.getByRole("combobox", { name: "Nguồn credit" }).selectOption("gift");
    await button("Áp dụng").click();
    await see("Đang lọc theo sử dụng");
    await see("-0,180 USD");
    await p.goto(url("users", { userId: "person-3" }));
    await see("Tin nhắn Emotion");
    await p.locator("summary").filter({ hasText: "Tin nhắn Emotion" }).click();
    await see("Lần gọi 5");
    await see("Lần gọi 5 · 2026-02-01 00:00:00 UTC · Thất bại · Không thu credit");
    await p.setViewportSize({ width: 375, height: 760 });
    await shot("chat-mobile");
    await link("Nguồn thu và chi phí").click();
    await see("Đối soát đơn ngoài hệ thống");
    await see("250.000");
    await p.getByRole("combobox", { name: "Nhóm chi phí theo" }).selectOption("funding");
    await see("Giá vốn chia theo tỷ trọng");
    await shot("sources-mobile");
    await link("Mua ngoài hệ thống").click();
    await see("1 người dùng trong kỳ");
    await see("0,120 USD");
    await shot("people-mobile");
    await link("studio1@localhost.test").click();
    await see("Số dư hiện tại");
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForFunction(() => scrollY > 300);
    await shot("user-mobile");
    await link("Tổng quan kinh doanh").click();
    await see("Giá vốn theo gói");
    await shot("business-mobile");
    await button("7 ngày").click();
    await see("Chưa phát sinh giao dịch");
    const [start, end] = await p
      .locator(".reports input[type=date]")
      .evaluateAll((nodes) => nodes.map((el) => el.value));
    assert.equal(Date.parse(end) - Date.parse(start), 6 * 86400000);
    await p.goto(url("users", { userId: "person-1", from: "2026-02-01" }));
    await see("Chưa có dữ liệu cho người dùng này");
    await p.goto(url("users", { userId: "u8" }).replace("/p8-report/", "/review-trace/"));
    await see("1 lượt thiếu giá vốn");
    await see("Dấu — là chưa đủ dữ liệu");
    assert.equal(await p.locator("dl").first().locator("dd").first().innerText(), "—");
    await shot("missing-cost-mobile");
    await p.goto(url("users", { userId: "u8" }));
    await see("Trang 1 / 10");
    await button("Trang sau").click();
    await see("Trang 2 / 10");
    await p.setViewportSize({ width: 1024, height: 768 });
    await p.goto(url("sources"));
    await see("Đối soát đơn ngoài hệ thống");
    await p.getByRole("combobox", { name: "Nhóm chi phí theo" }).selectOption("accounts");
    await shot("sources-tablet");
    await link("images").click();
    await see("205 người dùng trong kỳ");
    assert.equal(await p.locator('input[name="providerAccountId"]').inputValue(), "images");
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: ["view"] }));
    await p.goto(url("users"));
    await see("206 người dùng trong kỳ");
    assert.equal(await button("Xuất CSV toàn kỳ").count(), 0);
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: [] }));
    await p.reload();
    await see("Bạn chưa có quyền xem báo cáo");
    assert.deepEqual(errors, []);
    console.log("Passed");
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
