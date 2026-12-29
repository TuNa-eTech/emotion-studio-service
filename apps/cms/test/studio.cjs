// Chạy với Playwright và Chrome trên dữ liệu local riêng, DEV_PORT_OFFSET=400.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
async function test() {
  const b = await chromium.launch({ channel: "chrome" });
  const p = await b.newPage();
  const slug = "cms-test-" + Date.now();
  const root = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 400));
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
    await see("Tạo kết nối đầu tiên");
    await fill("Tên gợi nhớ", "Mô phỏng");
    await reason();
    await btn("Tạo kết nối").click();
    await see("Đang bật");
    await btn("Kiểm tra kết nối").focus();
    await p.keyboard.press("Enter");
    await see("Kết nối mô phỏng sẵn sàng");
    await see("Còn 5 bước");
    await shot("connections");
    await p.getByRole("link", { name: "Thêm model", exact: true }).click();
    assert.equal(await input("Tên model").inputValue(), "fixture");
    await shot("add-model");
    await btn("Thêm vào danh mục").click();
    await see("Chưa có giá vốn hoặc giá bán.");
    const cost = "Giá vốn mỗi ảnh (USD)";
    // Kết nối mô phỏng cho xem trọn luồng chạy thử mà không gọi nhà cung cấp nào.
    await p.locator("summary").filter({ hasText: "Chạy thử tạo ảnh" }).click();
    await btn("Chạy thử một lần").click();
    await see("App nhận được kết quả này");
    await p.getByRole("img", { name: "Ảnh chạy thử" }).waitFor();
    await p.waitForFunction(() => document.querySelector("main figure img")?.naturalWidth === 1);
    await fill(cost, "0,0000001");
    assert(await btn("Xem trước giá").isDisabled());
    await fill("Giá bán mỗi ảnh (credit)", "20000");
    await p.getByText("Tùy chọn nâng cao").click();
    await fill("Hoàn khi lỗi % (để trống dùng 100%)", "75");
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
      await input("Bật tạo ảnh, video và lời đọc").check();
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
    assert.equal(await input("Credit mỗi tháng").inputValue(), "420000");
    await tab("Ví credit");
    await btn("Bỏ thay đổi").click();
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
      baseUrl: "https://api.vilao.ai/v1",
      enabled: true,
      environment: "test",
      revision: 1,
      verification: "unverified",
      changedAt: now,
      fingerprint: "0123",
    };
    const created = [];
    await p.route("**/ai/connections", (r) => {
      if (r.request().method() === "GET") return r.fulfill({ json: [c] });
      created.push(r.request().postDataJSON());
      return r.fulfill({ status: 201, json: { ...c, id: crypto.randomUUID(), provider: "custom" } });
    });
    await p.route("**/ai/connections/" + c.id + "/models", (r) =>
      r.fulfill({ json: { status: "ok", httpStatus: 200, models: ["anh-moi-1", "video-moi-1"] } }),
    );
    const dummy = crypto.randomUUID();
    await p.route("**/ai/connections/" + c.id, (r) => {
      const data = r.request().postDataJSON();
      assert(data.secret === dummy && data.revision === 1);
      c.revision++;
      return r.fulfill({ json: c });
    });
    await tab("Kết nối");
    await see("https://api.vilao.ai/v1");
    await see("mã nhận dạng 0123");
    await btn("Thay khóa").click();
    const secret = p.locator("main input[type=password]");
    await secret.fill(dummy);
    await reason();
    await btn("Lưu khóa mới").click();
    await p.waitForFunction(() => !document.querySelector("main input[type=password]"));
    assert.equal(c.revision, 2);
    assert(!(await p.content()).includes(dummy));
    // API tự khai báo: URL sai không gửi được, URL đúng được chuẩn hóa.
    await btn("Thêm kết nối").click();
    await p.getByRole("radio", { name: /API tương thích OpenAI/ }).check();
    await fill("Khóa API", dummy);
    await fill("Tên gợi nhớ", "API riêng");
    await reason();
    await fill("URL API", "https://api.example.com/v1/images/generations");
    await see("Nhập địa chỉ gốc");
    assert(await btn("Tạo kết nối").isDisabled());
    await fill("URL API", "https://API.example.com/v1/");
    await shot("custom-connection");
    await btn("Tạo kết nối").click();
    await btn("Thêm kết nối").waitFor();
    assert.deepEqual(created, [
      { provider: "custom", label: "API riêng", baseUrl: "https://api.example.com/v1", secret: dummy, reason: "Kiểm tra cục bộ" },
    ]);
    assert(!(await p.content()).includes(dummy));
    // Chọn model từ danh sách của nhà cung cấp, rồi duyệt ngay trên dòng của model.
    let approvals = [];
    await p.route("**/ai/approvals", (r) => {
      if (r.request().method() === "POST") {
        const { approved, reason: why, mapping: m, ...target } = r.request().postDataJSON();
        assert(why);
        const mapping = [m.style, m.size, m.sendQuality ? "quality" : "-", m.fixedDuration ? "fixed" : "-"].join("/");
        approvals = approved ? [{ ...target, mapping, actor: "test", createdAt: now }] : [];
      }
      return r.fulfill({ json: approvals });
    });
    await p.getByRole("link", { name: "Thêm model", exact: true }).click();
    // Danh sách tự tải. Tên có vẻ là video không được gợi ý cho mục đích tạo ảnh.
    await see("Khóa này có 2 model, 1 tên");
    assert.equal(await p.getByRole("combobox", { name: "Tên model" }).inputValue(), "");
    assert.equal(await btn("video-moi-1").count(), 0);
    await btn("anh-moi-1").click();
    await shot("pick-model");
    await btn("Thêm vào danh mục").click();
    await see("Chưa duyệt.");
    await fill("Lý do duyệt", "Đã đối chiếu giá");
    await btn("Duyệt model").click();
    await see("Đã duyệt.");
    assert.equal(approvals[0].model, "anh-moi-1");
    assert.equal(approvals[0].capability, "image.generate.v1");
    assert.equal(approvals[0].mapping, "images/pixels/quality/-");
    // Đổi cách gọi thì mất hiệu lực duyệt.
    const pick = (name, value) => p.getByRole("combobox", { name, exact: true }).selectOption(value);
    await pick("Dạng API", "chat_image");
    await see("Chưa duyệt.");
    assert.equal(await p.getByRole("combobox", { name: "Gửi kích thước" }).inputValue(), "ratio");
    // Giá VND quy đổi theo tỷ giá, đổi tỷ giá thì tính lại.
    const vnd = "Giá vốn mỗi lần gọi (VND)";
    assert(await input(vnd).isDisabled());
    await fill("Tỷ giá: VND cho 1 USD", "25000");
    await fill(vnd, "450");
    await see("Tương đương 0,018 USD");
    await fill("Tỷ giá: VND cho 1 USD", "20000");
    await see("Tương đương 0,0225 USD");
    // Lần chạy thử gửi đúng cấu hình đang soạn. Phản hồi ở đây là giả, không gọi nhà cung cấp.
    const trial = { id: crypto.randomUUID(), externalId: null, files: [], httpStatus: 200 };
    let sentTrial;
    await p.route("**/ai/trials", (r) => {
      sentTrial = r.request().postDataJSON();
      const problem = "Có phản hồi nhưng không lấy được tệp kết quả.";
      return r.fulfill({ json: { ...trial, status: "failed", problem, response: '{"choices":[]}' } });
    });
    await p.locator("summary").filter({ hasText: "Chạy thử tạo ảnh" }).click();
    await btn("Chạy thử một lần").click();
    await see("Chưa đạt");
    await p.locator("summary").filter({ hasText: "Phản hồi của nhà cung cấp (HTTP 200)" }).click();
    await see('{"choices":[]}');
    assert.equal(sentTrial.model, "anh-moi-1");
    assert.deepEqual(sentTrial.mapping, { style: "chat_image", size: "ratio", sendQuality: false, fixedDuration: false });
    await p.setViewportSize({ width: 1440, height: 900 });
    await shot("mapping-desktop");
    await p.setViewportSize({ width: 375, height: 800 });
    await shot("mapping-375");
    // Video đang tạo thì CMS tự tra lại bằng mã, không gửi lệnh tạo lần hai.
    await btn("Thêm model").click();
    await p.getByRole("radio", { name: /Tạo video/ }).check();
    await p.waitForFunction(() => document.querySelector("main input[placeholder^='Tên đúng']")?.value === "video-moi-1");
    await btn("Thêm vào danh mục").click();
    let submits = 0;
    let checks = 0;
    await p.route("**/ai/trials", (r) => {
      submits++;
      return r.fulfill({ json: { ...trial, externalId: "v1", status: "waiting", problem: null, response: null } });
    });
    await p.route("**/ai/trials/*/check", (r) => {
      checks++;
      assert.equal(r.request().postDataJSON().externalId, "v1");
      const files = [{ index: 0, mimeType: "video/mp4", sizeBytes: 9, width: 1280, height: 720, durationMs: 20000 }];
      const problem = "Tệp trả về khác kích thước hoặc thời lượng đã yêu cầu.";
      return r.fulfill({ json: { ...trial, externalId: "v1", status: "failed", files, problem, response: null } });
    });
    await p.locator("summary").filter({ hasText: "Chạy thử tạo video" }).click();
    await btn("Chạy thử một lần").last().click();
    await see("Đang tạo");
    await btn("Đặt cố định 20 giây").waitFor({ timeout: 20000 });
    assert.deepEqual([submits, checks], [1, 1]);
    await btn("Đặt cố định 20 giây").click();
    assert.equal(await input("Model luôn trả bao nhiêu giây").inputValue(), "20");
    assert(await input("Thời lượng cố định theo model").isChecked());
    await shot("approval");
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
