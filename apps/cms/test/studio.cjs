// Chạy với Playwright và Chrome trên dữ liệu local riêng, DEV_PORT_OFFSET=400.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
async function test() {
  const b = await chromium.launch({ channel: "chrome" });
  const p = await b.newPage();
  const slug = "cms-test-" + Date.now();
  const root = "http://localhost:5573";
  const path = root + "/apps/" + slug + "/ai";
  const api = root + "/api/apps/" + slug + "/ai";
  const shots = process.env.CMS_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const btn = (name) => p.getByRole("button", { name, exact: true });
  const tab = (name) => p.getByRole("link", { name, exact: true }).click();
  const input = (name) => p.getByLabel(name, { exact: true });
  const fill = (name, value) => input(name).fill(value);
  const see = (text) => p.getByText(text, { exact: false }).first().waitFor();
  const reason = () => p.locator("input[name=reason]:visible").last().fill("Kiểm tra cục bộ");
  const shot = async (name) => {
    await p.evaluate(() => document.fonts.ready);
    assert(
      await p.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll("main input, main button, main select")].every(
            (x) => x.getBoundingClientRect().right <= innerWidth + 1,
          ),
      ),
    );
    if (shots) await p.screenshot({ path: shots + "/" + name + ".png", fullPage: true });
  };
  p.setDefaultTimeout(6500);
  p.on("dialog", (d) => d.accept());
  try {
    assert.equal(
      (await p.request.post(root + "/api/apps", { data: { slug, name: "CMS local", tagline: "" } })).status(),
      201,
    );
    await p.goto(path);
    await see("Chưa có kết nối");
    await fill("Tên kết nối", "Mô phỏng");
    await reason();
    await btn("Tạo kết nối").click();
    await see("Đang bật");
    await p.locator("main summary").first().focus();
    await p.keyboard.press("Enter");
    await btn("Kiểm tra nội bộ").click();
    await see("Kiểm tra nội bộ thành công");
    await shot("connections");
    await tab("Model và giá");
    await btn("Thêm mức chất lượng").click();
    const cost = "Giá vốn (USD)";
    await fill(cost, "0,0000001");
    assert(await btn("Xem trước giá").isDisabled());
    await fill("Giá tay (credit, ưu tiên nếu có)", "20000");
    await fill("Hoàn % (để trống dùng 100%)", "75");
    await fill("Bằng chứng tương thích", "Mô phỏng");
    const preview = async (text, expected) => {
      await fill(cost, text);
      const received = p.waitForRequest((r) => r.url() === api + "/preview-price");
      await btn("Xem trước giá").click();
      assert.equal((await received).postDataJSON().catalog.models[0].price.costMicros, expected);
      await see("Giá bán (nhập tay)");
    };
    await preview("", null);
    await preview("0", 0);
    await preview("0.000001", 1);
    await preview("0.027", 27000);
    await preview("0,027", 27000);
    await p.locator("dd").getByText("0,027", { exact: true }).waitFor();
    await p.locator("dd").getByText("0,073", { exact: true }).waitFor();
    await see("Giá bán (nhập tay)");
    for (const n of ["20.000", "6.750", "15.000", "5.000"])
      await p.locator("dd").getByText(n, { exact: true }).waitFor();
    for (const width of [1440, 375]) {
      await p.setViewportSize({ width, height: 800 });
      await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
      await p.waitForFunction(() => scrollY > 0 && scrollY + innerHeight >= document.body.scrollHeight - 2);
      await p.evaluate(() => scrollTo(0, 0));
      await shot("catalog-" + width);
    }
    await reason();
    await btn("Lưu nháp").click();
    await btn("Công bố bản 1").waitFor();
    const toast = p.locator("[data-sonner-toast][data-visible=true]").filter({ hasText: "Đã lưu nháp" }).first();
    await toast.waitFor();
    const rect = await toast.boundingBox();
    assert(rect && rect.x >= 0 && rect.x + rect.width <= 375);
    await toast.evaluate(async (node) => {
      await Promise.allSettled(node.getAnimations().map((animation) => animation.finished));
    });
    if (shots) await p.screenshot({ path: shots + "/toast-375.png" });
    await reason();
    await btn("Công bố bản 1").click();
    await see("Bản 2 đang tắt");
    assert.equal(await input(cost).inputValue(), "0,027");
    assert.equal(
      (await (await p.request.get(api + "/settings/catalog")).json()).published.settings.value.models[0].price
        .manualCredits,
      20000,
    );
    // Chỉ dùng model mô phỏng trong ứng dụng thử mới.
    {
      await input("Cho phép sử dụng dịch vụ AI").check();
      await input("Bật mức này").check();
      await reason();
      await btn("Lưu nháp").click();
      await btn("Công bố bản 3").waitFor();
      await reason();
      await btn("Công bố bản 3").click();
      if (process.env.CMS_CORE_ONLY === "1") {
        await p.locator("main [role=alert]").waitFor();
        assert.equal((await (await p.request.get(api + "/settings/catalog")).json()).published.revision, 2);
      } else {
        await see("Bản 4 đang bật");
        const live = (await (await p.request.get(api + "/settings/catalog")).json()).published.settings.value;
        assert(live.enabled && live.models[0].enabled && live.models[0].model === "fixture");
      }
    }
    await tab("Trial");
    await fill("Credit mỗi tháng", "450000");
    await reason();
    await btn("Lưu nháp").click();
    await btn("Công bố bản 1").waitFor();
    await reason();
    await btn("Công bố bản 1").click();
    await see("Bản 2 đang tắt");
    await shot("trial");
    await fill("Credit mỗi tháng", "470000");
    await reason();
    await btn("Lưu nháp").click();
    await btn("Công bố bản 3").waitFor();
    await reason();
    await btn("Công bố bản 3").click();
    await see("Bản 4 đang tắt");
    await p.locator("summary").filter({ hasText: "Công bố 2 /" }).click();
    await btn("Khôi phục bản 2").locator("..").locator("input").fill("Khôi phục");
    await btn("Khôi phục bản 2").click();
    await see("Bản 5 đang tắt");
    assert.equal(await input("Credit mỗi tháng").inputValue(), "450000");
    const endpoint = api + "/settings/trial";
    const state = await (await p.request.get(endpoint)).json();
    await fill("Credit mỗi tháng", "420000");
    assert.equal(
      (
        await p.request.put(endpoint, { data: { settings: state.settings, revision: 5, reason: "Ghi đồng thời" } })
      ).status(),
      200,
    );
    await reason();
    await btn("Lưu nháp").click();
    await see("Dữ liệu đã thay đổi");
    assert.equal((await (await p.request.get(endpoint)).json()).revision, 6);
    await tab("Ví credit");
    await see("Số ví");
    await p.getByRole("combobox", { name: "Tài khoản" }).selectOption({ index: 1 });
    await see("Khả dụng");
    await see("Chưa có bút toán");
    const user = await p.getByRole("combobox", { name: "Tài khoản" }).inputValue();
    const email = (await (await p.request.get(root + "/api/users")).json()).find((x) => x.id === user).email;
    assert(email.endsWith("@localhost.test"));
    for (let i = 0; i < 21; i++)
      assert.equal(
        (
          await p.request.post(root + "/api/apps/" + slug + "/credits/grants", {
            data: { email, requestKey: crypto.randomUUID(), amount: 100, note: "Thử phân trang" },
          })
        ).status(),
        200,
      );
    await p.reload();
    await p.getByRole("combobox", { name: "Tài khoản" }).selectOption(user);
    await btn("Cũ hơn").click();
    await see("Trang 2");
    await p.locator("main summary").first().click();
    await see("Số dư sau giao dịch");
    await see("Còn lại");
    await shot("wallet");
    await tab("Tác vụ");
    await see("Không có tác vụ");
    await shot("jobs");
    await tab("Nhật ký");
    await see("connection.create");
    await shot("audit");
    console.log("Core OK");
    const safety = async () => (await p.request.get(api + "/safety")).json();
    assert.equal((await safety()).revision, 0);
    await tab("An toàn");
    await fill("Trần ngày (USD)", "3.5");
    await input("Tạm dừng yêu cầu mới").uncheck();
    await reason();
    await btn("Lưu giới hạn").click();
    await btn("Dừng khẩn cấp").waitFor();
    assert.equal((await safety()).dailyMicros, 3500000);
    await reason();
    await btn("Dừng khẩn cấp").click();
    await see("Đang tạm dừng");
    assert.equal((await safety()).paused, true);
    assert.equal((await safety()).revision, 2);
    await shot("safety");
    await p.goto(root + "/apps/" + slug + "/billing");
    await see("Đang đóng bán");
    await shot("billing");
    await p.goto(path);
    // Giao dịch kiểm tra trên hợp đồng AdminAiJob, không tạo tác vụ thật.
    const now = new Date().toISOString();
    const job = {
      id: crypto.randomUUID(),
      status: "needs_review",
      capability: "video.generate.v1",
      provider: "simulated",
      version: crypto.randomUUID(),
      model: "fixture",
      user: { id: crypto.randomUUID(), email: "tester@localhost.test", name: "Test", createdAt: now },
      heldCredits: 100,
      chargedCredits: null,
      refundPercent: 75,
      createdAt: now,
      finishedAt: null,
      resultUrl: null,
      providerRequestId: "fixture",
      canRecheck: true,
      error: null,
    };
    await p.route("**/ai/jobs*", (r) => r.fulfill({ json: [job] }));
    await p.route("**/ai/jobs/*/recheck", async (r) => {
      assert.deepEqual(Object.keys(r.request().postDataJSON()), ["reason"]);
      job.error = "Chưa có bằng chứng mới";
      await r.fulfill({ json: job });
    });
    await p.route("**/ai/jobs/*/resolve", async (r) => {
      assert.equal(r.request().postDataJSON().outcome, "billed_failure");
      Object.assign(job, { status: "failed", chargedCredits: 25, refundedCredits: 75, finishedAt: now });
      await r.fulfill({ json: job });
    });
    let key;
    await p.route("**/ai/jobs/*/adjustments", async (r) => {
      const body = r.request().postDataJSON();
      assert.equal(body.amount, 25);
      if (!key) {
        key = body.requestKey;
        return r.abort();
      }
      assert.equal(body.requestKey, key);
      Object.assign(job, { chargedCredits: 0, refundedCredits: 100 });
      await r.fulfill({ json: job });
    });
    await tab("Tác vụ");
    await p.locator("main summary").first().click();
    const trace = new URL(await p.getByRole("link", { name: "Lịch sử chi phí tác vụ" }).getAttribute("href"), root);
    assert.equal(trace.pathname, "/apps/" + slug + "/reports");
    assert.equal(trace.searchParams.get("tab"), "usage");
    assert.deepEqual(JSON.parse(trace.searchParams.get("filter")), {
      jobId: job.id,
      from: "1970-01-01",
      to: "9999-12-31",
    });
    await p.getByText("Tra cứu video đã gửi").click();
    await p.locator("details details input[name=reason]").fill("Tra cứu theo mã video");
    await btn("Yêu cầu tra cứu").click();
    await see("Chưa có bằng chứng mới");
    assert.equal(job.chargedCredits, null);
    await p.getByRole("combobox", { name: "Kết luận theo bằng chứng" }).selectOption("billed_failure");
    await reason();
    await btn("Ghi kết luận").click();
    await see("Thất bại /");
    await p.locator("main summary").first().click();
    await fill("Số credit hoàn thêm", "25");
    await reason();
    await btn("Hoàn sau thu").click();
    await see("Chưa xác nhận được kết quả");
    await btn("Hoàn sau thu").click();
    await p.waitForFunction(() => !document.querySelector("main details[open]"));
    assert.equal(job.chargedCredits, 0);
    const c = {
      id: crypto.randomUUID(),
      label: "Kiểm tra thay khóa",
      provider: "vilao",
      enabled: true,
      environment: "test",
      revision: 1,
      verification: "unverified",
      changedAt: now,
      fingerprint: "0123",
    };
    await p.route("**/ai/connections", (r) => r.fulfill({ json: [c] }));
    const dummy = crypto.randomUUID();
    await p.route("**/ai/connections/" + c.id, (r) => {
      const data = r.request().postDataJSON();
      assert(data.secret === dummy && data.revision === 1);
      c.revision++;
      return r.fulfill({ json: c });
    });
    await tab("Kết nối");
    await p.locator("main summary").first().click();
    await see("•••• 0123");
    await p.getByRole("combobox", { name: "Thao tác" }).selectOption("rotate");
    const secret = p.locator("main input[type=password]");
    await secret.fill(dummy);
    await p.locator("main details input[name=reason]").fill("Đổi khóa thử");
    await btn("Thay khóa").click();
    await p.waitForFunction(() => !document.querySelector("main details[open]"));
    assert.equal(c.revision, 2);
    assert(!(await p.content()).includes(dummy));
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    await p.route("**/ai/permissions", async (r) => {
      await hold;
      await r.fulfill({ json: ["view"] });
    });
    await p.goto(path);
    await see("Đang tải");
    await shot("loading");
    release();
    await see("Chế độ chỉ xem");
    assert.equal(await btn("Tạo kết nối").count(), 0);
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: [] }));
    await p.reload();
    await see("Bạn chưa có quyền xem");
    await shot("denied");
    await p.route("**/ai/permissions", (r) => r.fulfill({ status: 503, json: {} }));
    await p.reload();
    await btn("Thử lại").waitFor();
    await shot("error");
    console.log("Safety, roles and error OK");
  } finally {
    await b.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
