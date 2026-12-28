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
    const distance = document.querySelector(".cinema").offsetHeight - innerHeight;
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

try {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 500]]) {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "no-preference" });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(landing + "/");
    await page.locator(".pinned .hero .frame.on").waitFor();
    await page.evaluate(() => document.fonts.ready);
    console.log(`${width} × ${height}`);
    if (width > 320) await measure(page);

    const positions = () => page.evaluate(() => [...document.querySelectorAll("[data-stop], #prompts")]
      .map(node => node.getBoundingClientRect().top + scrollY));
    const stops = await positions();
    assert.equal(stops.length, 6);
    const jump = y => page.evaluate(top => scrollTo({ top, behavior: "instant" }), y);
    async function at(i) {
      await page.waitForFunction(index => {
        const marker = document.querySelectorAll("[data-stop], #prompts")[index];
        const panel = marker.closest("[data-stop]").querySelector(".frame");
        return Math.abs(marker.getBoundingClientRect().top) <= 1 && panel.matches(".on:not([inert])") &&
          document.querySelector(".chapters a[aria-current]") === document.querySelectorAll(".chapters a")[index] &&
          !document.querySelector(".piece.airborne");
      }, i);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await at(0);

    // Nhả chuột giữa hai cảnh rồi đổi hướng trong lúc giấy đang ghép.
    const middle = Math.round(stops[1] * .42);
    await page.mouse.wheel(0, middle);
    await page.waitForFunction(y => scrollY > y + 3, middle);
    await page.mouse.wheel(0, -middle);
    await page.waitForFunction(y => scrollY < y, middle);
    await jump(0);
    await at(0);
    await page.mouse.wheel(0, middle);
    await at(1);
    await page.mouse.wheel(0, -middle);
    await at(0);

    for (const i of [2, 3, 4, 5, 3, 0]) {
      await jump(stops[i]);
      await at(i);
    }
    await page.goto(landing + "/#faq");
    await at(4);
    const faq = page.locator("#faq details");
    await faq.first().locator("summary").click();
    await faq.first().locator(".prose").waitFor();
    const expanded = await positions();
    assert.ok(expanded[5] >= stops[5]);
    await jump(expanded[5]);
    await at(5);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".cinema.pinned").waitFor({ state: "detached" });
    assert.equal(await page.locator(".frame[inert],.piece.airborne").count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
