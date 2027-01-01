// Dùng Playwright cục bộ như scroll-ui.mjs, chỉ cần server landing.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const landing = process.env.LANDING_ORIGIN ?? "http://localhost:4321";

async function testEditor(page) {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const byId = id => page.locator("#" + id);
  const click = id => byId(id).click();
  const prompt = key => page.locator(`[data-effect="${key}"]`).click();
  const title = byId("title-input");
  const handle = page.locator(".handle");
  const canvas = page.locator(".viewer canvas");
  const size = () => canvas.evaluate(c => [c.width, c.height]);
  const ready = () => page.waitForFunction(() => {
    const v = document.querySelector(".viewer video");
    return v.readyState >= 2 && !v.seeking;
  });

  await page.goto(landing + "/");
  const entry = page.locator(".hero a[href='/demo/']");
  await entry.click();
  await page.waitForURL(landing + "/demo/");
  await ready();
  await page.evaluate(() => document.fonts.ready);
  await handle.waitFor();
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await prompt("short");
  await prompt("vertical");
  await prompt("mono");
  assert.deepEqual(await size(), [720, 1280]);
  assert.equal(await byId("seek").getAttribute("max"), "10");
  await click("before");
  assert.deepEqual(await size(), [1280, 720]);
  assert.equal(await byId("seek").getAttribute("max"), "20");
  await click("after");
  await click("undo");
  assert.equal(await page.locator('[data-effect="mono"]').getAttribute("aria-pressed"), "false");
  await click("redo");
  await click("next");
  await ready();
  assert.equal(await title.inputValue(), "Crossing");
  await click("expand");
  await handle.press("Enter");
  await page.locator("#title-input:focus").waitFor();
  await title.fill("Băng qua");
  await click("before");
  await click("after");
  assert.equal(await title.inputValue(), "Băng qua");
  await handle.scrollIntoViewIfNeeded();
  const pos = await handle.boundingBox();
  const x = pos.x + pos.width / 2;
  const y = pos.y + pos.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 35, { steps: 6 });
  await page.mouse.up();
  assert.ok((await handle.boundingBox()).y < pos.y - 28);
  await click("undo");
  assert.equal(await title.inputValue(), "Băng qua");
  await click("language");
  await click("play");
  await page.waitForFunction(() => document.querySelector("video").currentTime > 5.3);
  await click("play");
  await click("export");
  const output = page.locator("#save canvas");
  const frame = () => output.evaluate(c => c.toDataURL());
  const start = await frame();
  assert.ok(start.length > 20000);
  await click("render");
  await page.waitForFunction(() => document.querySelector("progress").value > .03);
  await click("cancel");
  await byId("still").waitFor();
  await ready();
  assert.ok(start === await frame(), "Sau khi hủy, ảnh PNG phải khớp đúng khung đã chọn");
  const png = page.waitForEvent("download");
  await click("still");
  assert.match((await png).suggestedFilename(), /\.png$/);
  await click("render");
  await byId("result").waitFor({ timeout: 26000 });
  const file = await byId("result").evaluate(async link => {
    const blob = await (await fetch(link.href)).blob();
    const v = document.createElement("video");
    v.src = link.href;
    await new Promise((resolve, reject) => {
      v.onloadedmetadata = resolve;
      v.onerror = reject;
    });
    return { bytes: blob.size, width: v.videoWidth, height: v.videoHeight, duration: v.duration };
  });
  assert.ok(file.bytes > 10000 && file.width === 720 && file.height === 1280);
  assert.ok(file.duration > 9 && file.duration < 11);
  await page.keyboard.press("Escape");
  await click("reset");
  assert.deepEqual(await size(), [1280, 720]);
  assert.equal(await title.inputValue(), "Beyond");
  assert.deepEqual(errors, []);
  console.log(page.viewportSize(), file);
}

for (const mobile of [false, true]) {
  const browser = mobile ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 },
      locale: mobile ? "vi-VN" : "en-US", reducedMotion: "reduce",
    });
    page.setDefaultTimeout(8000);
    await testEditor(page);
  } finally {
    await browser.close();
  }
}
