// Dùng Playwright cục bộ như scroll-ui.mjs, chỉ cần server landing.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium, webkit } = createRequire(import.meta.url)("playwright");
const landing = process.env.LANDING_ORIGIN ?? "http://localhost:4321";

const ready = (page, time) => page.waitForFunction(expected => {
  const v = document.querySelector(".viewer video");
  return v.readyState >= 2 && !v.seeking && (expected == null || Math.abs(v.currentTime - expected) < 1 / 24);
}, time);

async function assertEnglishDemo(page) {
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  assert.equal(await page.locator("#export").innerText(), "Export");
  assert.equal(await page.locator("#chat-input").inputValue(), "Make a 10-second vertical trailer. Start with the astronaut.");
  assert.equal(await page.locator("#split").getAttribute("aria-label"), "Split at playhead");
  assert.equal(await page.locator("#filter").getAttribute("placeholder"), "Search media");
}

async function testEditor(page) {
  const byId = id => page.locator("#" + id);
  const click = id => byId(id).click();
  const prompt = key => page.locator(`[data-effect="${key}"]`).click();
  const title = byId("title-input");
  const handle = page.locator(".handle");
  const canvas = page.locator(".viewer canvas");
  const size = () => canvas.evaluate(c => [c.width, c.height]);

  await page.goto(landing + "/");
  const entry = page.locator(".hero a[href='/demo/']");
  await entry.click();
  await page.waitForURL(landing + "/demo/");
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  await handle.waitFor();
  await assertEnglishDemo(page);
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
  await ready(page);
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
  await click("play");
  await page.waitForFunction(() => document.querySelector("video").currentTime > 5.3);
  await click("play");
  await click("export");
  assert.equal(await byId("save-title").innerText(), "Save your cut");
  const output = page.locator("#save canvas");
  const frame = () => output.evaluate(c => c.toDataURL());
  const start = await frame();
  assert.ok(start.length > 20000);
  await click("render");
  await page.waitForFunction(() => document.querySelector("progress").value > .03);
  await click("cancel");
  await byId("still").waitFor();
  await ready(page);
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
  console.log(page.viewportSize(), file);
}

const original = ["Sunset", "Fjord", "Night drive", "Orbit"];
const clips = page => page.locator(".strip button span").allTextContents();
const duration = page => page.locator("#seek").evaluate(input => Number(input.max));

async function testChat(page) {
  const handle = page.locator(".handle");
  const size = () => page.locator(".viewer canvas").evaluate(c => [c.width, c.height]);
  const position = () => handle.evaluate(el => [parseFloat(el.style.left), parseFloat(el.style.top)]);
  await page.goto(landing + "/demo/?lang=vi");
  await ready(page);
  await handle.waitFor();
  await assertEnglishDemo(page);
  const initial = await position();
  await page.locator("#send").click();
  // Orbit nằm ở giây 15 trong video nguồn, nay phải phát từ đầu bản dựng.
  await ready(page, 15);
  assert.match(await page.locator(".answer p").last().innerText(), /The trailer opens with Orbit\. The 9:16 cut runs for 10 seconds\./);
  assert.deepEqual(await size(), [720, 1280]);
  assert.equal(await duration(page), 10);
  assert.equal(await page.locator(".strip .active span").textContent(), "Orbit");
  assert.equal(await page.locator("#seek").inputValue(), "0");
  await page.locator("#undo").click();
  await ready(page);
  assert.deepEqual(await size(), [1280, 720]);
  assert.equal(await duration(page), 20);
  assert.deepEqual(await clips(page), original);

  await page.locator("#comment").click();
  const sketch = page.locator(".sketch");
  const { width, height } = await sketch.boundingBox();
  await sketch.click({ position: { x: width * .63, y: height * .25 } });
  await page.locator("#send-mark").click();
  await page.locator("#attachment").waitFor();
  assert.equal(await page.locator("#chat-input").inputValue(), "Move the title here");
  await page.locator("#send").click();
  const [left, top] = await position();
  assert.ok(Math.abs(left - 63) < 1 && Math.abs(top - 25) < 1, `Tiêu đề ở ${left}%, ${top}%`);
  assert.ok(await page.locator("#attachment").isHidden());
  assert.ok(await page.locator("#send-mark").isHidden());
  await page.locator("#undo").click();
  assert.deepEqual(await position(), initial);
}

async function testTimeline(page) {
  const strip = page.locator(".strip");
  const clip = strip.locator("button");
  const undo = () => page.locator("#undo").click();
  const drag = async (locator, dx) => {
    const box = await locator.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 10 });
    await page.mouse.up();
  };
  const filter = page.locator("#filter");
  await filter.fill("Orbit");
  assert.equal(await page.locator("#count").textContent(), "1 file");
  await filter.clear();
  assert.equal(await page.locator("#count").textContent(), "4 files");
  await strip.scrollIntoViewIfNeeded();
  const width = await strip.evaluate(el => el.clientWidth);
  await drag(clip.nth(2), -width / 2);
  const reordered = ["Night drive", "Sunset", "Fjord", "Orbit"];
  assert.deepEqual(await clips(page), reordered);
  await page.locator('#items [data-media="0"] button').first().click();
  assert.equal(await strip.locator(".active span").textContent(), "Sunset");
  assert.equal(await page.locator("#seek").inputValue(), "5");
  await ready(page, 0);
  await drag(strip.locator(".active .grip"), -width / 20);
  const trimmed = await duration(page);
  assert.ok(Math.abs(trimmed - 19) < .05);
  await clip.nth(1).click();
  await page.locator("#split").click();
  assert.deepEqual(await clips(page), ["Night drive", "Sunset", "Sunset", "Fjord", "Orbit"]);
  assert.equal(await duration(page), trimmed);
  await undo();
  assert.deepEqual(await clips(page), reordered);
  assert.equal(await duration(page), trimmed);
  await undo();
  assert.equal(await duration(page), 20);
  await undo();
  assert.deepEqual(await clips(page), original);

  const chooser = page.waitForEvent("filechooser");
  await page.locator("#upload").click();
  await (await chooser).setFiles(fileURLToPath(new URL("../apps/landing/public/reel/peak.webp", import.meta.url)));
  await clip.nth(4).waitFor();
  assert.equal(await strip.locator(".active span").textContent(), "peak.webp");
  assert.equal(await duration(page), 25);
  await undo();
  assert.deepEqual(await clips(page), original);
  assert.equal(await duration(page), 20);
}

for (const mobile of [false, true]) {
  const browser = mobile ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: mobile ? { width: 375, height: 812 } : { width: 1280, height: 800 },
      locale: mobile ? "vi-VN" : "en-US", reducedMotion: "reduce",
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await testEditor(page);
    await testChat(page);
    if (!mobile) await testTimeline(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
