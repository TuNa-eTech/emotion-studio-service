// Chỉ chạy với D1 và Worker local riêng. Tạo một app thử mới cho từng lần chạy.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const origin = "http://localhost:" + (5173 + Number(process.env.DEV_PORT_OFFSET));
const slug = "sales-" + crypto.randomUUID();
const app = "/apps/" + slug;

async function run() {
  assert(process.env.DEV_PORT_OFFSET && process.env.DEV_STATE_DIR, "Cần chỉ định D1 và cổng local thử nghiệm riêng");
  const browser = await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({ viewport: { width: 375, height: 760 } });
  p.setDefaultTimeout(12000);
  const button = (name) => p.getByRole("button", { name, exact: true });
  const post = async (path, data) => {
    const response = await p.request.post(origin + "/api" + path, { data, maxRedirects: 0 });
    assert(response.ok(), path + " / " + response.status());
    return response.json();
  };
  const bounds = async (root) => {
    await p.evaluate(() => document.fonts.ready);
    const bad = await root.locator("button, input, select").evaluateAll((nodes) =>
      nodes
        .filter((n) => {
          const r = n.getBoundingClientRect();
          return (
            r.width &&
            (r.x < -1 || r.right > innerWidth + 1 || (n.tagName === "BUTTON" && n.scrollWidth > n.clientWidth + 1))
          );
        })
        .map((n) => n.name || n.textContent),
    );
    assert.deepEqual(bad, []);
  };
  try {
    await post("/apps", { slug, name: "Đối soát thử", tagline: "" });
    for (const [reference, currency] of [
      ["VND1", "VND"],
      ["VND2", "VND"],
      ["USD1", "USD"],
    ]) {
      await post(app + "/manual-grants", {
        requestKey: crypto.randomUUID(),
        email: "old@example.test",
        userId: null,
        credits: 100,
        license: null,
        note: "",
        payment: { reference, channel: "Đại lý", currency, amountMinor: currency === "VND" ? 250000 : 1000 },
      });
    }
    await p.goto(origin + app + "/licenses");
    await button("Ghi đơn ngoài hệ thống").click();
    await p.getByLabel("Email người nhận").fill("new@example.test");
    await button("Tra cứu tài khoản").click();
    const dialog = p.getByRole("dialog");
    await dialog.locator('[name="reference"]').fill("NEW1");
    await dialog.locator('[name="price"]').fill("250000");
    await dialog.locator('[name="fee"]').fill("0");
    await dialog.locator('[name="rate"]').fill("25000");
    await bounds(dialog);
    await button("Kiểm tra trước khi cấp").click();
    await dialog.getByText("25.000 VND/USD").waitFor();
    await button("Xác nhận cấp").click();
    await button("Xong").click();
    const path = app + "/reports/manual-sales/list";
    const created = await post(path, { missing: false, search: "NEW1" });
    assert.equal(created.items[0].feeMinor, 0);
    assert.equal(created.items[0].vndPerUsd, 25000);
    await p.goto(origin + app + "/reports?tab=sources");
    const form = p
      .locator("section")
      .filter({ has: p.getByRole("heading", { name: "Đối soát đơn ngoài hệ thống" }) })
      .last();
    await form.getByLabel("Tỷ giá chung (VND/USD)").fill("25500");
    await button("Điền tỷ giá còn trống trên trang").click();
    await form.getByLabel("Phí đơn VND1 (VND)").fill("0");
    await form.getByLabel("Phí đơn VND2 (VND)").fill("1250");
    await form.getByLabel("Phí đơn USD1 (USD)").fill("0,25");
    await form.getByLabel("Lý do đối soát").fill("Theo sao kê");
    await bounds(form);
    await button("Xem trước đối soát").click();
    await form.getByText("Kiểm tra 3 đơn trước khi ghi").waitFor();
    assert.equal((await post(path, {})).items.length, 3);
    await bounds(form);
    await button("Xác nhận đối soát").click();
    await form.getByText("Đã đối soát 3 đơn.").waitFor();
    await form.getByText("Không có đơn phù hợp.").waitFor();
    await p.setViewportSize({ width: 1366, height: 860 });
    await form.locator("select[name=mode]").selectOption("all");
    await button("Tìm đơn").click();
    await form.getByText(/NEW1/).first().waitFor();
    await bounds(form);
    const result = await post(path, { missing: false });
    assert.deepEqual(
      result.items.map((s) => [s.reference, s.feeMinor, s.vndPerUsd]),
      [
        ["NEW1", 0, 25000],
        ["USD1", 25, null],
        ["VND2", 1250, 25500],
        ["VND1", 0, 25500],
      ],
    );
    console.log("Đơn mới, đối soát theo lô và hiển thị 375/1366 px đã đạt.");
  } finally {
    await browser.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
