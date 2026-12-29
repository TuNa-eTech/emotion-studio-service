// Chạy sau db:seed trên Worker cục bộ, chỉ dùng nhà cung cấp mô phỏng.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const offset = Number(process.env.DEV_PORT_OFFSET ?? 700);
const origin = "http://localhost:" + (5173 + offset);
const app = "emotion-studio";
const root = origin + "/apps/" + app + "/ai";
const api = origin + "/api/apps/" + app + "/ai";

// Dùng đường công khai của ứng dụng để đối soát với quản trị. Không gửi dữ liệu hoặc khóa ra ngoài máy.
async function pilot(request, slug) {
  const server = "http://localhost:" + (8787 + offset);
  const base = "/apps/" + slug;
  const admin = origin + "/api" + base;
  const site = "http://localhost:" + (4321 + offset);
  const url = server + "/v1/me" + base + "/agent";
  const { createHub } = await import("../../../scripts/lib/hub.ts");
  const hub = createHub({ apiOrigin: server, cmsOrigin: origin, siteOrigin: site });
  const choice = { feature: "chat", model: "emotion-1", effort: null };
  const post = async (path, data, headers) => {
    const response = await request.post(url + path, { headers, data });
    assert(response.ok(), path + " / " + response.status());
    return response;
  };
  for (const [email, allowed] of [
    ["outsider@localhost.test", false],
    ["tester@localhost.test", true],
  ]) {
    const headers = { Authorization: "Bearer " + (await hub.signIn(email)) };
    const grant = await request.post(admin + "/credits/grants", {
      data: {
        email,
        requestKey: crypto.randomUUID(),
        amount: 50000,
        note: "Thử nhóm ở máy cục bộ",
      },
    });
    assert(grant.ok());
    const models = await (await request.get(url + "/models", { headers })).json();
    const input = { ...choice, requestKey: crypto.randomUUID() };
    if (!allowed) {
      assert.equal(models.status, "paused");
      assert.deepEqual(models.models, []);
      assert.equal((await request.post(url + "/turns", { headers, data: input })).status(), 503);
      continue;
    }
    assert.equal(models.status, "ready");
    assert.equal(models.models[0].name, "Trợ lý đã duyệt");
    assert(!("providerAccountId" in models.models[0]));
    const turn = await (await post("/turns", input, headers)).json();
    assert.equal(turn.heldCredits, 50000);
    const call = async (body) => {
      const stream = await (await post("/turns/" + turn.id + "/calls/" + crypto.randomUUID(), body, headers)).text();
      const frame = stream.split("\n\n").find((s) => s.startsWith("event: done"));
      assert(frame);
      return JSON.parse(frame.split("\ndata: ")[1]).message;
    };
    const message = {
      role: "user",
      content:
        "simulate:" +
        JSON.stringify([
          { toolCalls: [{ function: { name: "read_project" } }], usage: { prompt_tokens: 101, completion_tokens: 20 } },
          { text: "Xong", usage: { prompt_tokens: 101, prompt_cache_hit_tokens: 50, completion_tokens: 20 } },
        ]),
    };
    const first = await call({
      messages: [message],
      tools: [{ type: "function", function: { name: "read_project" } }],
    });
    assert.equal(first.tool_calls[0].function.name, "read_project");
    await call({ messages: [message, first, { role: "tool", tool_call_id: first.tool_calls[0].id, content: "{}" }] });
    const finish = await (await post("/turns/" + turn.id + "/finish", { outcome: "completed" }, headers)).json();
    assert.equal(finish.calls, 2);
    assert.equal(finish.chargedCredits, 65);
    const audit = await (await request.post(admin + "/ai/wallets/audit", { data: {} })).json();
    assert.equal(audit.held, 0);
    assert.equal(audit.ledger, 99935);
    assert.deepEqual(audit.exceptions, []);
    const report = await (await request.get(admin + "/studio/agent/turns")).json();
    assert.equal(report.items.length, 1);
    assert.equal(report.items[0].chargedCredits, 65);
    assert(!JSON.stringify(report).includes("simulate:"));
  }
  console.log("Nhóm thử cục bộ đạt. Ngoài nhóm bị chặn, tin trong nhóm gọi 2 lần, thu 65 credit, hết khoản giữ.");
}

async function test() {
  const browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage();
  let confirm = false;
  p.on("dialog", async (dialog) => {
    if (confirm) await dialog.accept();
    else await dialog.dismiss();
  });
  let probes = 0;
  p.on("request", (r) => {
    if (r.url().endsWith("/studio/agent/tests")) probes++;
  });
  p.setDefaultTimeout(6500);
  const button = (name) => p.getByRole("button", { name, exact: true });
  const radio = p.getByRole("radio", { name: /AI viết code/ });
  try {
    const state = await (await p.request.get(api + "/settings/agent")).json();
    const model = state.published.settings.value.models[0];
    const connections = await (await p.request.get(api + "/connections")).json();
    const a = connections.find((c) => c.id === model.providerAccountId);
    assert(a.provider === "simulated" && a.environment === "development");
    await p.goto(root);
    const item = p.getByRole("article", { name: a.label, exact: true });
    await item.getByText("Dùng cho").waitFor();
    await item.getByRole("link", { name: "Thêm model", exact: true }).waitFor();
    await item.getByText(new RegExp(model.name)).first().waitFor();
    const usage = await item.innerText();
    await item.getByRole("link", { name: "Thêm model", exact: true }).click();
    await p.getByText("Dùng để làm gì", { exact: true }).waitFor();
    assert.deepEqual({ used: usage.includes(model.name), choices: await radio.count() }, { used: true, choices: 1 });
    await radio.check();
    assert.equal(await button("Thêm vào danh mục").count(), 0);
    await button("Tiếp tục với Emotion").click();
    await p.getByText("Đang dùng kết nối", { exact: false }).first().waitFor();
    assert.equal(new URL(p.url()).searchParams.get("connection"), a.id);
    assert.equal(probes, 0);

    // Hai kết nối cùng loại trên một ứng dụng mới. Chọn đúng dòng thứ hai.
    const slug = "code-" + Date.now();
    const reason = "Thử cục bộ";
    const path = origin + "/apps/" + slug + "/ai";
    const admin = origin + "/api/apps/" + slug + "/ai";
    assert.equal(
      (await p.request.post(origin + "/api/apps", { data: { slug, name: "Thử Emotion", tagline: "" } })).status(),
      201,
    );
    const make = async (label) =>
      (await p.request.post(admin + "/connections", { data: { provider: "simulated", reason, label } })).json();
    const selected = await make("Kết nối dành cho trợ lý");
    await make("Kết nối khác");
    const read = async (scope) => (await p.request.get(admin + "/settings/" + scope)).json();
    const save = async (name) => {
      const btn = button(name);
      await btn.locator("xpath=ancestor::form").locator("input[name=reason]").fill(reason);
      await btn.click();
    };
    const field = (name) =>
      ["Đang dùng kết nối", "Kết nối", "Chọn kết nối cho Emotion", "Phạm vi sử dụng AI"].includes(name)
        ? p.getByRole("combobox", { name, exact: true })
        : p.getByLabel(name, { exact: true });
    const see = (name) => p.getByText(name).first().waitFor();
    const add = button("Thêm vào bản nháp");
    const go = button("Tiếp tục với Emotion");
    const account = p.getByRole("article", { name: selected.label, exact: true });
    const nav = p.getByRole("navigation", { name: "Dịch vụ AI", exact: true });
    const tab = (name) => nav.getByRole("link", { name, exact: true }).click();
    const verifyViewport = async (target, title) => {
      for (const width of [390, 768, 1440]) {
        await p.setViewportSize({ width, height: 850 });
        await p.evaluate(() => document.fonts.ready);
        await target.scrollIntoViewIfNeeded();
        await target.click({ trial: true });
        assert(
          await p.evaluate(
            () =>
              document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll("main input, main select, main button, main a")].every((el) => {
                const r = el.getBoundingClientRect();
                return !r.width || (r.left >= -1 && r.right <= innerWidth + 1);
              }),
          ),
          title + " " + width,
        );
        if (process.env.CMS_SHOTS)
          await p.screenshot({ path: process.env.CMS_SHOTS + "/" + title + "-" + width + ".png" });
        await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
        await p.waitForFunction(() => innerHeight + scrollY >= document.body.scrollHeight - 2);
      }
    };
    await p.goto(path);
    await account.getByRole("link", { name: "Thêm model", exact: true }).click();
    await field("Tên model").fill("only-media");
    await radio.check();
    await verifyViewport(go, "purpose");
    await radio.focus();
    await p.keyboard.press("ArrowDown");
    assert.equal(await field("Tên model").inputValue(), "only-media");
    await radio.check();
    await go.focus();
    await p.keyboard.press("Enter");
    await add.waitFor();
    assert.equal(await field("Đang dùng kết nối").inputValue(), selected.id);
    await p.reload();
    await add.waitFor();
    await p.goBack();
    await radio.waitFor();
    await p.goForward();
    await add.waitFor();
    assert.equal((await read("agent")).revision, 0);
    await add.dblclick();
    const modelField = field("Model tại nhà cung cấp");
    await modelField.waitFor();
    assert.equal(await modelField.count(), 1);
    assert.equal(await modelField.inputValue(), "fixture");
    assert.equal(await field("Kết nối").inputValue(), selected.id);
    await p.waitForFunction(() => document.activeElement?.matches("[data-provider-model]"));
    assert(!new URL(p.url()).searchParams.has("intent"));
    assert.equal(await add.count(), 0);
    await see(/10.000 credit/);
    await see(/0,1095 USD/);
    await see(/27.375 credit/);
    await see(/0,05296 USD/);
    assert(await button("Chạy thử").isDisabled());
    await field("Ngân sách mỗi ngày UTC (USD)").fill("1");
    await field("Bật Emotion").check();
    assert.equal(await field("Phạm vi sử dụng AI").inputValue(), "selected");
    await see("Nhóm thử đang trống");
    await field("Email đăng nhập").fill("tester@localhost.test");
    await button("Tra mã").click();
    await button("Thêm vào nhóm").click();
    await field("Tên hiển thị").fill("Trợ lý thử nghiệm");
    await verifyViewport(button("Chạy thử"), "agent");
    await button("Chạy thử").click();
    assert.equal(probes, 0);
    confirm = true;
    await modelField.fill("ignore-tools");
    await button("Chạy thử").click();
    await see("Sửa các bước lỗi");
    assert.equal(await button("Duyệt model").count(), 0);
    await modelField.fill("serial");
    await button("Chạy thử").click();
    await see("Tôi đã kiểm tra");
    await field("Lý do duyệt hoặc thu hồi").fill(reason);
    assert(await button("Duyệt model").isDisabled());
    await p.getByLabel(/Tôi đã kiểm tra/).check();
    await button("Duyệt model").click({ trial: true });
    await modelField.fill("fixture");
    await p.route("**/studio/agent/tests", (r) =>
      r.fulfill({ body: "data: null\n\n", contentType: "text/event-stream" }),
    );
    await button("Chạy thử").click();
    await see("Chưa xác nhận đủ kết quả");
    assert.equal(await button("Duyệt model").count(), 0);
    await p.unroute("**/studio/agent/tests");
    await button("Chạy thử").click();
    await field("Lý do duyệt hoặc thu hồi").fill(reason);
    await button("Duyệt model").click();
    await see("Đã duyệt cách gọi này");
    assert.equal(probes, 4);
    await field("Tên hiển thị").fill("Trợ lý đã duyệt");
    await see("Đã duyệt cách gọi này");
    await modelField.fill("other");
    await see("Mô phỏng không bắt buộc duyệt");
    await modelField.fill("fixture");
    await save("Lưu nháp");
    await button("Công bố bản 1").waitFor();
    assert.equal((await read("agent")).published, null);
    await save("Công bố bản 1");
    await see("Bản 2 đang bật");
    await pilot(p.request, slug);
    assert.equal((await read("agent")).published.settings.value.audience.userIds.length, 1);
    assert.equal((await read("catalog")).revision, 0);
    assert.equal((await read("trial")).revision, 0);
    await tab("Kết nối");
    await account.getByText(/Trợ lý đã duyệt/).waitFor();
    await account.getByRole("button", { name: "Tắt", exact: true }).click();
    await see("Các model cần kiểm tra");
    await account.getByRole("button", { name: "Tắt", exact: true }).click();
    await account.getByRole("link", { name: "Thêm model", exact: true }).click();
    await field("Credit trên 1 USD").fill("230000");
    await radio.check();
    await go.click();
    await button("Ở lại").click();
    assert.equal(await field("Credit trên 1 USD").inputValue(), "230000");
    await go.click();
    await save("Lưu nháp và tiếp tục");
    await add.waitFor();
    assert.equal((await read("catalog")).draft.settings.value.creditsPerUsd, 230000);
    await button("Hủy").click();
    await button("Thêm model Emotion").click();
    assert.equal(await field("Chọn kết nối cho Emotion").inputValue(), "");
    await field("Chọn kết nối cho Emotion").selectOption(selected.id);
    await add.click();
    await see("Cùng đích gọi");
    const ids = field("Mã model (chữ thường, số, gạch nối)");
    await ids.last().fill("emotion-1");
    assert(await button("Lưu nháp").isDisabled());
    await ids.last().fill("emotion-2");
    await modelField.last().fill("another");
    await save("Lưu nháp");
    await see("Nháp 3 của");
    await tab("Kết nối");
    await account.getByText(/Nháp có thay đổi/).waitFor();
    await account.getByRole("link", { name: "Thêm model", exact: true }).click();
    await field("Credit trên 1 USD").fill("240000");
    await radio.check();
    await go.click();
    await button("Bỏ thay đổi").click();
    await add.waitFor();
    assert.equal(await modelField.count(), 2);
    assert.equal((await read("catalog")).settings.value.creditsPerUsd, 230000);
    assert.equal((await read("agent")).revision, 3);
    assert.equal(probes, 4);
    console.log("Đạt luồng thêm, chạy thử, duyệt, công bố, nháp, hai kết nối và ba kích thước.");
  } finally {
    await browser.close();
  }
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
