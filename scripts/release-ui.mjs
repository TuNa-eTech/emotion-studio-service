// Chạy bằng Playwright cục bộ trên bản build LANDING_OFFLINE=1, không cần kết nối GitHub hay R2.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const landing = process.env.LANDING_ORIGIN ?? "http://localhost:4321";
const id = "12345678-1234-4123-a123-123456789012";
const publishedAt = "2026-01-01T00:00:00.000Z";
const platforms = ["macos-arm64", "macos-x64", "windows-x64", "linux-x64"];
const release = (version, targets) => ({
  id,
  version,
  channel: "stable",
  status: "published",
  publishedAt,
  createdAt: publishedAt,
  changelog: "Release notes <img src=x onerror=alert(1)>",
  assets: targets.map((platform) => ({
    platform,
    file: {
      id,
      filename: "example.zip",
      contentType: "application/zip",
      size: 10,
      sha256: "0".repeat(64),
      url: "https://example.test/unused.zip",
    },
  })),
});

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [375, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(5000);
    let releases = [release("1.0.0", platforms.filter((platform) => platform !== "macos-x64"))];
    await page.route("**/v1/apps/emotion-studio/releases", (route) =>
      route.fulfill({
        json: releases,
        headers: { "Access-Control-Allow-Origin": "*" },
      }),
    );
    await page.goto(landing + "/");
    const open = () => page.locator("header [data-download]").click();
    const modal = page.locator("#downloads");
    const close = () => page.keyboard.press("Escape");
    const links = modal.locator("[data-platform]:visible");
    await open();
    await modal.getByText("Version 1.0.0").waitFor();
    assert.equal(await links.count(), 3);
    const intel = modal.locator('[data-platform="macos-x64"]');
    assert.equal(await intel.isVisible(), false);
    await close();
    releases = [release("1.0.0", platforms)];
    await open();
    await intel.waitFor();
    assert.match(await intel.innerText(), /macOS \(Intel\)/);
    assert.equal(await links.count(), 4);
    for (const platform of platforms) {
      const link = modal.locator(`[data-platform="${platform}"]`);
      assert.ok((await link.getAttribute("href")).endsWith("/v1/apps/emotion-studio/download/" + platform));
      assert.ok(await link.isVisible());
      await link.scrollIntoViewIfNeeded();
      assert.ok(await link.evaluate((node) => node.scrollWidth <= node.clientWidth));
    }
    assert.ok(await modal.evaluate((node) => node.scrollWidth <= node.clientWidth));
    await close();
    releases.unshift(release("1.0.1", ["linux-x64"]));
    await open();
    await modal.getByText("Version 1.0.1").waitFor();
    assert.equal(await links.count(), 4);
    assert.match(await modal.locator('[data-platform="windows-x64"]').innerText(), /v1\.0\.0/);
    assert.match(await intel.innerText(), /v1\.0\.0/);
    await close();
    await page.goto(landing + "/changelog/");
    await page.getByRole("heading", { name: "1.0.1" }).waitFor();
    assert.equal(await page.locator("[data-releases] article").count(), 2);
    assert.equal(await page.locator("[data-releases] img").count(), 0);
    releases = [];
    await open();
    await modal.getByText(/preparing the first release/).waitFor();
    assert.equal(await links.count(), 0);
    await page.close();
    console.log(`✓ ${width}px: tải file, bổ sung nền tảng, lịch sử và gỡ bản phát hành`);
  }
} finally {
  await browser.close();
}
