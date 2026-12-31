// Chạy với Playwright cục bộ như release-ui.mjs. Đo cùng 300 khung hình
// để so sánh hai bản trên cùng máy, không đặt ngưỡng thời gian phụ thuộc GPU.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");
const landing = process.env.LANDING_ORIGIN ?? "http://localhost:4321";
const browser = await chromium.launch({ channel: "chrome" });

async function measure(page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  const read = async () => Object.fromEntries((await session.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  const before = await read();
  const intervals = await page.evaluate(async () => {
    const distance = document.querySelector("main").getBoundingClientRect().bottom + scrollY - innerHeight;
    const samples = [];
    let prev = await new Promise(requestAnimationFrame);
    for (let i = 1; i <= 300; i++) {
      scrollTo({ top: (1 - Math.abs(1 - i / 150)) * distance, behavior: "instant" });
      const now = await new Promise(requestAnimationFrame);
      samples.push(now - prev);
      prev = now;
    }
    return samples;
  });
  const after = await read();
  await session.detach();
  const layouts = after.LayoutCount - before.LayoutCount;
  const style = Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000);
  const p95 = intervals.sort((a, b) => a - b)[284];
  console.log(`${layouts} lần bố cục, ${style} ms tính CSS, p95 ${p95.toFixed(1)} ms/khung`);
}

async function checkTimeline(page) {
  const timeline = page.getByRole("group", { name: "Showreel timeline" });
  const seek = timeline.getByRole("slider");
  const at = time => page.waitForFunction(target => {
    const video = document.querySelector(".hero video");
    return video.readyState >= 2 && !video.seeking && Math.abs(video.currentTime - target) < .1;
  }, time);

  const preview = timeline.locator(".thumbnail");
  await seek.hover();
  await preview.waitFor();
  assert.match(await preview.innerText(), /^00:(09|10):\d\d$/);
  assert.equal(await seek.inputValue(), "3", "Xem trước không được thay đổi vị trí phát");
  await page.mouse.move(0, 0);
  await preview.waitFor({ state: "hidden" });
  await seek.press("ArrowRight");
  await at(Number(await seek.inputValue()));
  await timeline.getByRole("button", { name: "Next shot" }).click();
  await at(5);
  assert.equal(await seek.inputValue(), "5");
  await timeline.getByRole("button", { name: "Play showreel" }).click();
  await page.waitForFunction(() => document.querySelector(".hero video").currentTime > 5.1);
}

async function openDemo(page, section) {
  const trigger = page.locator(section + " [data-watch]");
  const player = page.locator(section + " [data-player]");
  const link = await trigger.getAttribute("href");
  await trigger.click();
  const frame = player.locator("iframe");
  await frame.waitFor();
  await player.frameLocator("iframe").getByText("YouTube stub").waitFor();
  assert.equal(await page.locator("main iframe").count(), 1);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.ok(await frame.evaluate(iframe => {
    for (let node = iframe; node; node = node.parentElement) {
      if (getComputedStyle(node).position === "fixed") return false;
    }
    return [document.documentElement, document.body].every(node =>
      !["hidden", "clip"].includes(getComputedStyle(node).overflowY));
  }), "Trình phát phải cuộn cùng nội dung trang");
  assert.ok(await page.locator(".hero video").evaluate(video => video.paused));
  const id = new URL(link).searchParams.get("v");
  assert.match(id, /^[\w-]{11}$/);
  assert.equal(await player.locator("a").getAttribute("href"), link);
  const embed = new URL(await frame.getAttribute("src"));
  assert.equal(embed.origin, "https://www.youtube-nocookie.com");
  assert.equal(embed.pathname, "/embed/" + id);
  return player.getByRole("button", { name: "Close video" });
}

async function checkDemo(page) {
  const frames = page.locator("main iframe");
  assert.equal(await frames.count(), 0);
  const close = await openDemo(page, ".hero");
  await close.focus();
  await page.keyboard.press("Escape");
  await frames.waitFor({ state: "detached" });
  await page.locator(".hero [data-watch]:focus").waitFor();

  // Đổi vị trí phát ngay khi bản đầu còn mở, không để hai video chạy cùng lúc.
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "auto");
  await openDemo(page, ".hero");
  const closeStudio = await openDemo(page, "#studio");
  assert.ok(await page.locator("#studio [data-player]").evaluate(node =>
    node.getAnimations({ subtree: true }).every(animation => animation.playState !== "running")));
  await closeStudio.click();
  await frames.waitFor({ state: "detached" });
  await page.locator("#studio [data-watch]:focus").waitFor();
}

async function checkNavigation(page) {
  const menu = page.locator("header .menu");
  const nav = page.locator("#navigation");
  const compact = await menu.isVisible();
  if (compact) {
    await menu.click();
    await nav.waitFor();
    await page.keyboard.press("Escape");
    await nav.waitFor({ state: "hidden" });
    assert.ok(await menu.evaluate(button => button.matches(":focus")));
  }

  for (const hash of ["#studio", "#agents", "#showcase", "#faq", "#create"]) {
    if (hash === "#create") {
      await page.goto(landing + "/" + hash);
    } else {
      if (compact) await menu.click();
      await nav.locator(`a[href="/${hash}"]`).click();
      if (compact) await nav.waitFor({ state: "hidden" });
    }
    await page.waitForURL(url => url.hash === hash);
    await page.waitForFunction(id => {
      const top = document.querySelector(id).getBoundingClientRect().top;
      return top >= -1 && top < innerHeight;
    }, hash);
    if (hash === "#agents") {
      const video = page.locator("#agents .cut video");
      await video.scrollIntoViewIfNeeded();
      assert.ok(await video.evaluate(el => el.paused));
      const vertical = page.locator('#agents [data-edit="vertical"]');
      const mono = page.locator('#agents [data-edit="mono"]');
      await vertical.click();
      await mono.click();
      assert.equal(await page.locator("#agents .ratio").innerText(), "9:16");
      assert.ok(await video.evaluate(el => getComputedStyle(el).filter.includes("grayscale")));
      const shorten = page.locator('#agents [data-edit="short"]');
      for (const speed of [2, 1]) {
        await shorten.click();
        assert.equal(await video.evaluate(el => el.playbackRate), speed);
        assert.equal(await vertical.getAttribute("aria-pressed"), "true");
        assert.equal(await mono.getAttribute("aria-pressed"), "true");
      }
      await vertical.click();
      await mono.click();
      assert.equal(await page.locator("#agents .ratio").innerText(), "16:9");
      assert.equal(await video.evaluate(el => getComputedStyle(el).filter), "none");
    }
    if (hash === "#showcase") {
      const art = page.locator("#examples img");
      assert.equal(await art.count(), 3);
      await art.evaluateAll(images => Promise.all(images.map(image => image.decode())));
    }
    if (hash === "#faq") {
      const first = page.locator("#faq details").first();
      await first.locator("summary").click();
      await first.locator(".prose").waitFor();
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), hash);
  }
}

try {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 500]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "no-preference" });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    // Không gửi yêu cầu ra YouTube, kể cả khi trình phát bị nạp sớm ngoài ý muốn.
    let embeds = 0;
    await page.route(/^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\//, route => {
      embeds++;
      return route.fulfill({ contentType: "text/html", body: "<p>YouTube stub</p>" });
    });
    await page.goto(landing + "/");
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), "smooth");
    console.log(`${width} × ${height}`);
    if (width > 320) await measure(page);

    await checkTimeline(page);
    assert.equal(embeds, 0);
    await checkDemo(page);
    await checkNavigation(page);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
