// Chỉ chạy trên CMS development có db:seed. Mọi đường gọi nhà cung cấp bên ngoài được thay bằng phản hồi mẫu.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");

async function test() {
  const root = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET ?? 700));
  const path = root + "/apps/emotion-studio/ai";
  const api = root + "/api/apps/emotion-studio/ai";
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(8500);
    const button = (name) => p.getByRole("button", { name, exact: true });
    const selector = (name) => p.getByRole("combobox", { name, exact: true });
    const see = (name) => p.getByText(name).first().waitFor();
    const radio = (name) => p.getByRole("radio", { name });
    const chat = radio(/AI viết code/);
    const agent = await (await p.request.get(api + "/settings/agent")).json();
    const catalog = await (await p.request.get(api + "/settings/catalog")).json();
    const live = agent.published.settings.value.models[0];
    const accounts = await (await p.request.get(api + "/connections")).json();
    const real = accounts.find((c) => c.id === live.providerAccountId);
    assert(real.provider === "simulated" && real.environment === "development");
    const mocked = (provider, label) => ({
      ...real,
      provider,
      label,
      id: crypto.randomUUID(),
      baseUrl: "https://api.example.org/v1",
      verification: "unverified",
    });
    const a = mocked("vilao", "Kết nối A");
    const b = mocked("custom", "Kết nối B");
    const video = mocked("runway", "Chỉ video");
    const off = { ...mocked("custom", "Đã tắt"), enabled: false };
    const to = (tab, id) => p.goto(path + "?tab=" + tab + (id ? "&connection=" + id : ""));
    let reads = 0;
    let writes = 0;
    let roles = ["view", "edit"];
    let release;
    let status = "ok";
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await p.route("**/ai/permissions", (r) => r.fulfill({ json: roles }));
    await p.route("**/ai/connections", (r) => r.fulfill({ json: [real, a, b, video, off] }));
    await p.route("**/ai/connections/*/models", async (r) => {
      reads++;
      const slow = r.request().url().includes(a.id);
      if (slow) await gate;
      const models = status !== "ok" ? [] : slow ? ["old-model"] : ["novel/assistant", "text-embedding", "rerank"];
      await r.fulfill({
        json: { status, models, httpStatus: status === "denied" ? 401 : status === "unlisted" ? 404 : 200 },
      });
    });
    await p.route("**/studio/agent/tests", (r) => {
      writes++;
      return r.abort();
    });
    await p.route("**/ai/approvals", (r) => {
      if (r.request().method() === "POST") writes++;
      return r.fulfill({ json: [] });
    });
    for (const id of [crypto.randomUUID(), off.id]) {
      await to("catalog", id);
      await see("Hãy chọn kết nối khác.");
      assert.equal(await selector("Kết nối").inputValue(), "");
    }
    await to("catalog", video.id);
    await see("Runway chưa hỗ trợ");
    assert(await chat.isDisabled());
    assert(await radio(/Tạo video/).isEnabled());
    await to("catalog", a.id);
    await chat.check();
    await button("Tiếp tục với Emotion").click();
    await button("Thêm vào bản nháp").click();
    const model = p.locator("[data-provider-model]").last();
    await model.fill("custom/new-name");
    assert.equal(await button("Lấy danh sách model").count(), 0);
    assert.equal(await button("Chạy thử").count(), 0);
    assert.equal(reads, 0);
    await p.getByRole("navigation", { name: "Dịch vụ AI" }).getByText("Kết nối", { exact: true }).click();
    await button("Bỏ thay đổi").click();
    roles = ["view", "publish"];
    await to("agent");
    await button("Chạy thử").waitFor();
    assert.equal(await button("Lưu nháp").count(), 0);
    assert.equal(await button("Thêm model Emotion").count(), 0);
    assert(await model.isDisabled());
    roles = ["view", "edit", "secrets"];
    await to("agent");
    await selector("Kết nối").selectOption(a.id);
    const load = button("Lấy danh sách model");
    const first = p.waitForResponse("**/connections/" + a.id + "/models");
    await load.click();
    await selector("Kết nối").selectOption(b.id);
    await load.click();
    await button("novel/assistant").waitFor();
    release();
    await first;
    await button("rerank").waitFor();
    assert.equal(await button("old-model").count(), 0);
    assert.equal(await model.inputValue(), "");
    await model.fill("novel/");
    await button("novel/assistant").click();
    await see("Danh sách chưa xác nhận");
    for (const [next, note] of [
      ["unlisted", "chưa hỗ trợ danh sách"],
      ["denied", "từ chối khóa"],
      ["failed", "Không nhận được danh sách"],
    ]) {
      status = next;
      await load.click();
      await see(note);
      assert.equal(await model.inputValue(), "novel/assistant");
    }
    assert.equal(writes, 0);
    await p.getByRole("navigation", { name: "Dịch vụ AI" }).getByText("Kết nối", { exact: true }).click();
    await button("Bỏ thay đổi").click();
    await p.route("**/ai/settings/catalog", (r) => r.fulfill({ status: 503, json: {} }));
    await to("connections");
    const item = p.getByRole("article", { name: real.label, exact: true });
    await item.getByText(/Chưa tải được Media/).waitFor();
    await item.getByText(new RegExp(live.name)).waitFor();
    assert.equal(await item.getByText("Chưa có model nào").count(), 0);
    await p.unroute("**/ai/settings/catalog");
    await item.getByRole("button", { name: "Thử lại" }).click();
    await item.getByText(/Chưa tải được Media/).waitFor({ state: "detached" });
    await to("catalog", real.id);
    const choices = [/Tạo ảnh/, /Sửa ảnh/, /Tạo video/, /Sửa video/, /Nối video/, /Lời đọc/];
    let sample;
    for (const name of choices) {
      await radio(name).check();
      await button("Thêm vào danh mục").click();
      await button("Thêm model").click();
    }
    assert.equal(await p.getByText("Bật model này", { exact: true }).count(), 6);
    const saving = new Promise((resolve) => {
      sample = resolve;
    });
    await p.route("**/ai/settings/catalog", (r) => {
      if (r.request().method() === "PUT") {
        sample(r.request().postDataJSON());
        return r.fulfill({ status: 409, json: {} });
      }
      return r.fulfill({ json: catalog });
    });
    await p.locator("input[name=reason]").first().fill("Kiểm tra 6 mục đích");
    await button("Lưu nháp").click();
    const body = await Promise.race([
      saving,
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error("Chưa lưu được danh mục")), 8500).unref();
      }),
    ]);
    assert.equal(body.settings.scope, "catalog");
    const models = body.settings.value.models;
    assert.equal(new Set(models.map((m) => m.capability)).size, 6);
    assert(!models.some((m) => m.capability === "agent.chat.v1"));
    await see("Dữ liệu đã thay đổi");
    await p.getByRole("navigation", { name: "Dịch vụ AI" }).getByText("Kết nối", { exact: true }).click();
    await button("Bỏ thay đổi").click();
    await p.unroute("**/ai/settings/catalog");
    const fill = (state, model, count) => ({
      ...state,
      settings: {
        ...state.settings,
        value: { ...state.settings.value, models: Array.from({ length: count }, () => model) },
      },
    });
    await p.route("**/ai/settings/catalog", (r) => r.fulfill({ json: fill(catalog, models[0], 128) }));
    await to("catalog", real.id);
    await see("Đã đủ 128 model media");
    await button("Tiếp tục với Emotion").waitFor();
    assert(await chat.isEnabled());
    assert(await radio(/Tạo ảnh/).isDisabled());
    await p.unroute("**/ai/settings/catalog");
    await p.route("**/ai/settings/agent", (r) => r.fulfill({ json: fill(agent, live, 16) }));
    await to("catalog", real.id);
    await see("Đã đủ 16 model Emotion");
    assert(await chat.isDisabled());
    assert(await radio(/Tạo ảnh/).isEnabled());
    assert.equal(writes, 0);
    console.log("Đạt phân quyền, đổi kết nối, lỗi một nguồn, 6 mục đích media và giới hạn 128/16.");
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
