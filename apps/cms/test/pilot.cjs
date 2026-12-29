// Sau db:seed, chỉ chạy trên CMS local có D1 riêng.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");

async function test() {
  const browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage();
  p.setDefaultTimeout(8000);
  const root = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 800));
  const slug = "pilot-" + Date.now();
  const route = "/apps/" + slug + "/ai";
  const state = async () => (await p.request.get(root + "/api" + route + "/settings/catalog")).json();
  const button = (name) => p.getByRole("button", { name, exact: true });
  const reason = async (name) => {
    const btn = button(name);
    await btn.locator("xpath=ancestor::form").locator("input[name=reason]").fill("Kiểm tra nhóm thử");
    await btn.click();
  };
  const mode = p.getByLabel("Phạm vi sử dụng AI");
  const email = p.getByLabel("Email đăng nhập");
  const shots = process.env.CMS_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  p.on("dialog", (dialog) => dialog.accept());
  try {
    assert.equal(
      (await p.request.post(root + "/api/apps", { data: { slug, name: "Nhóm thử local", tagline: "" } })).status(),
      201,
    );
    await p.goto(root + route + "?tab=catalog");
    assert.equal(await mode.inputValue(), "all");
    await mode.selectOption("selected");
    await p
      .getByText(/Nhóm trống/)
      .first()
      .waitFor();
    await email.fill("absent@example.test");
    await button("Tra mã").click();
    await p.getByText(/chưa có tài khoản/i).waitFor();
    await email.fill("tester@localhost.test");
    await email.press("Enter");
    await button("Thêm vào nhóm").click();
    const id = await p.locator("main li code").innerText();
    assert(id && !id.includes("@"));
    await email.fill("tester@localhost.test");
    await button("Tra mã").click();
    await p.getByText("Đã có trong nhóm").waitFor();
    await email.fill("");
    for (const width of [1440, 375]) {
      await p.setViewportSize({ width, height: 800 });
      await mode.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await p.evaluate(() => document.fonts.ready);
      const remove = button("Loại " + id);
      await remove.scrollIntoViewIfNeeded();
      assert(
        await p.evaluate(
          () =>
            document.documentElement.scrollWidth <= innerWidth &&
            [...document.querySelectorAll("main input, main select, main code, main button")].every((el) => {
              const r = el.getBoundingClientRect();
              return r.left >= 0 && r.right <= innerWidth + 1;
            }),
        ),
      );
      await remove.click({ trial: true });
      if (shots) await p.screenshot({ path: shots + "/pilot-" + width + ".png" });
      await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await p.waitForFunction(() => scrollY > 0 && scrollY + innerHeight >= document.body.scrollHeight - 2);
    }
    await reason("Lưu nháp");
    await button("Công bố bản 1").waitFor();
    assert.equal((await state()).published, null);
    await reason("Công bố bản 1");
    await p.getByText("Bản 2 đang tắt").waitFor();
    assert.deepEqual((await state()).published.settings.value.audience, { mode: "selected", userIds: [id] });
    await button("Loại " + id).click();
    await reason("Lưu nháp");
    await reason("Công bố bản 3");
    await p.getByText("Bản 4 đang tắt").waitFor();
    assert.deepEqual((await state()).published.settings.value.audience.userIds, []);
    await p.locator("summary").filter({ hasText: "Công bố 2 /" }).click();
    await reason("Khôi phục bản 2");
    await p.getByText("Bản 5 đang tắt").waitFor();
    assert.deepEqual((await state()).published.settings.value.audience.userIds, [id]);
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: ["view"] }));
    await p.reload();
    await p.getByText("Chế độ chỉ xem").waitFor();
    await mode.waitFor();
    assert(await mode.isDisabled());
    assert.equal(await button("Lưu nháp").count(), 0);
    assert.equal(await button("Loại " + id).count(), 0);
    assert.equal(await email.count(), 0);
    console.log("Đạt kiểm tra nhóm thử ở 375 và 1440 px", slug);
  } finally {
    await browser.close();
  }
}
test().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
