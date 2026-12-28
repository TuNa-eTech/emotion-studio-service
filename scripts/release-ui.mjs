// Chạy bằng Playwright cục bộ trên bản build LANDING_OFFLINE=1, không cần kết nối GitHub hay R2.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const landing = process.env.LANDING_ORIGIN ?? "http://localhost:4321";
const id = "12345678-1234-4123-a123-123456789012";
const publishedAt = "2026-01-01T00:00:00.000Z";
const platforms = ["macos-arm64", "macos-x64", "windows-x64", "linux-x64"];
const release = (version, targets = platforms) => ({
  id,
  version,
  channel: "stable",
  status: "published",
  publishedAt,
  createdAt: publishedAt,
  changelog: "Release notes <img src=x onerror=alert(1)>",
  assets: targets.map((platform) => {
    const old = version === "0.1.0";
    const extension = {
      "macos-x64": "dmg",
      "macos-arm64": "dmg",
      "windows-x64": old ? "zip" : "exe",
      "linux-x64": old ? "tar.gz" : "deb",
    }[platform];
    const filename = `Emotion-Studio-${version}-${platform}.${extension}`;
    return {
      platform,
      file: {
        id,
        filename,
        contentType: "application/octet-stream",
        size: filename.length,
        sha256: createHash("sha256").update(filename).digest("hex"),
      },
    };
  }),
});

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [width, height, system, cpu, expected] of [
    [375, 812, "Windows", "x86", "windows-x64"],
    [1440, 900, "macOS", "arm", "macos-arm64"],
    [320, 500, "macOS", "", undefined],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: width === 375 ? "no-preference" : "reduce",
    });
    await page.addInitScript(({ system, cpu }) => {
      window.paperMotion = [];
      document.addEventListener("animationstart", event => {
        window.paperMotion.push(event.animationName);
        if (document.documentElement.matches(".arriving.returning")) window.paperReturn = true;
      });
      Object.defineProperty(navigator, "userAgentData", {
        configurable: true,
        value: {
          platform: system,
          mobile: false,
          async getHighEntropyValues() {
            return cpu ? { architecture: cpu, bitness: "64" } : {};
          },
        },
      });
    }, { system, cpu });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("request", (req) => {
      if (req.method() !== "GET" || req.postDataBuffer()) errors.push(`Unexpected upload: ${req.url()}`);
    });
    const capture = async (name) => {
      if (process.env.CAPTURE_DIR) await page.screenshot({ animations: "disabled", path: `${process.env.CAPTURE_DIR}/${name}-${width}.png` });
    };
    let releases = [release("0.1.0", platforms.filter((platform) => platform !== "macos-x64"))];
    let hold;
    let offline = false;
    await page.route("**/v1/apps/emotion-studio/releases", async (route) => {
      if (offline) return route.abort();
      const api = new URL(route.request().url()).origin;
      for (const item of releases) {
        for (const { file } of item.assets) file.url ??= `${api}/files/${id}/${file.filename}`;
      }
      const json = structuredClone(releases);
      await hold;
      return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": "*" } });
    });
    const requests = [];
    await page.route("**/files/**", (route) => {
      const url = route.request().url();
      requests.push(url);
      const filename = url.split("/").pop();
      return route.fulfill({
        contentType: "application/octet-stream",
        headers: { "Content-Disposition": "attachment; filename*=UTF-8''" + filename },
        body: filename,
      });
    });
    await page.goto(landing + "/");
    const visitDownloads = async () => {
      const link = page.locator("header a[data-download]");
      assert.equal(await link.getAttribute("href"), "/download/");
      await link.click();
      await page.waitForURL("**/download/");
    };
    const downloads = page.locator("#downloads");
    assert.equal(await downloads.count(), 0);
    assert.equal(await page.locator("#create a[data-download]").getAttribute("href"), "/download/");
    assert.equal(await page.locator("footer a[data-download]").getAttribute("href"), "/download/");
    const refresh = () => downloads.locator("button[data-refresh]").click();
    const links = downloads.locator("[data-platform]:visible");
    const rows = downloads.locator(".manifest > .option");
    const recommended = downloads.locator(".manifest > .option[data-recommended]");
    const checkRecommendation = async () => {
      if (!expected) {
        await downloads.locator("[data-device-note]").filter({ hasText: "About This Mac" }).waitFor();
        assert.equal(await recommended.count(), 0);
        return;
      }
      await recommended.getByText("Recommended", { exact: true }).waitFor();
      assert.equal(await recommended.count(), 1);
      assert.equal(await rows.first().locator("[data-platform]").getAttribute("data-platform"), expected);
      assert.ok(await recommended.locator(`[data-platform="${expected}"]`).isVisible());
    };
    const back = downloads.locator("[data-back]");
    const guide = downloads.locator("[data-guide]");
    const hash = guide.locator("code");
    const copy = guide.locator("[data-copy]");
    const retry = guide.locator("[data-file]");
    const verify = guide.locator("[data-verify]");
    const result = guide.locator("[data-result]");
    const compare = async (content) => {
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), verify.click()]);
      await picker.setFiles({ name: "local-test", mimeType: "application/octet-stream", buffer: Buffer.from(content) });
    };
    const fits = async () => {
      assert.ok(await downloads.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    };
    await visitDownloads();
    assert.equal(await downloads.evaluate(node => !!node.closest("dialog")), false);
    if (width === 375) {
      // Các mảnh giấy của cả hai trang xuất hiện cùng lúc trong quá trình chuyển cảnh.
      await page.waitForFunction(() => window.paperMotion.filter(name => name.startsWith("dock")).length === 5);
      if (await page.evaluate(() => "CSSViewTransitionRule" in window && "PageSwapEvent" in window)) {
        assert.equal(await page.evaluate(() => window.paperMotion.filter(name => name === "rip").length), 5);
      }
      await page.waitForFunction(() => !document.documentElement.classList.contains("arriving"));
    } else {
      assert.equal(await page.locator("html.arriving").count(), 0);
    }
    await page.locator("[data-watch]").press("Enter");
    await page.locator("#reel[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("#reel").waitFor({ state: "hidden" });
    await downloads.getByText("Version 0.1.0").waitFor();
    assert.equal(await links.count(), 3);
    await checkRecommendation();
    assert.equal(await rows.count(), 4);
    assert.equal(await downloads.locator(".option[data-ready]").count(), 3);
    const unavailable = downloads.locator(".option:not([data-ready]) .unavailable");
    assert.ok(await unavailable.isVisible());
    assert.equal((await unavailable.textContent()).trim(), "Not available yet");
    const intel = downloads.locator('[data-platform="macos-x64"]');
    assert.equal(await intel.isVisible(), false);
    await downloads.locator("#help-windows-x64").click();
    await guide.getByText("Extract All").waitFor();
    await back.click();
    await downloads.locator("#help-linux-x64").click();
    await guide.getByText("Extract Here").waitFor();
    await back.click();

    releases = [release("0.1.1")];
    await refresh();
    await downloads.getByText("Version 0.1.1").waitFor();
    assert.equal(await links.count(), 4);
    assert.equal(await downloads.locator(".option[data-ready]").count(), 4);
    await checkRecommendation();
    await fits();
    await capture("downloads");
    const steps = ["Applications", "Applications", "Start menu", "App Center"];
    for (const [index, { platform, file }] of releases[0].assets.entries()) {
      const link = downloads.locator(`[data-platform="${platform}"]`);
      assert.equal(await link.getAttribute("href"), file.url);
      assert.equal(await link.getAttribute("data-sha256"), file.sha256);
      assert.ok(await link.isVisible());
      assert.ok(await link.evaluate((node) => node.scrollWidth <= node.clientWidth));
      const preview = downloads.locator(`#help-${platform}`);
      await preview.press("Enter");
      assert.ok(await guide.isVisible());
      assert.ok(await downloads.locator("[data-title]:focus, [data-guide]:focus-within").count());
      assert.equal(requests.length, index);
      assert.ok((await guide.locator("[data-steps]").innerText()).includes(steps[index]));
      assert.equal(await hash.textContent(), file.sha256);
      assert.equal(await retry.getAttribute("href"), file.url);
      assert.equal(await guide.locator("[data-name]").textContent(), file.filename);
      await fits();
      await capture(platform);
      if (platform === "windows-x64") {
        await page.evaluate(() => {
          window.reads = 0;
          const read = File.prototype.arrayBuffer;
          File.prototype.arrayBuffer = function () {
            window.reads++;
            return read.call(this);
          };
        });
        await compare("wrong size");
        await result.getByText(/doesn’t match/).waitFor();
        assert.equal(await page.evaluate(() => window.reads), 0);
        await compare(file.filename);
        await result.getByText(/matches this release/).waitFor();
        await capture("match");
        await compare("x".repeat(file.size));
        await result.getByText(/doesn’t match/).waitFor();
        assert.equal(await page.evaluate(() => window.reads), 2);
        await capture("mismatch");
        await back.click();
        await preview.press("Enter");
        assert.equal(await result.textContent(), "");
      }
      if (platform !== "linux-x64") {
        await guide.locator("summary").click();
        await guide.getByText(platform === "windows-x64" ? "Run anyway" : "Open Anyway").waitFor();
        await capture(platform + "-warning");
      }
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: { writeText: async (value) => { window.copied = value; } },
        });
      });
      await copy.click();
      await guide.getByText("Copied", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.copied), file.sha256);
      await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
      await copy.click();
      await guide.getByText(/copy it manually/).waitFor();
      assert.equal(await page.evaluate(() => window.getSelection().toString()), file.sha256);
      await retry.scrollIntoViewIfNeeded();
      assert.ok(await retry.isVisible());
      await fits();
      await back.click();
      assert.ok(await preview.evaluate((node) => document.activeElement === node));
      const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
      assert.equal(download.suggestedFilename(), file.filename);
      assert.equal(await hash.textContent(), file.sha256);
      assert.equal(requests[index], file.url);
      await back.click();
      assert.ok(await link.evaluate((node) => document.activeElement === node));
    }
    // Trả kết quả trễ sau khi quay lại và chọn nền tảng khác.
    await downloads.locator("#help-windows-x64").click();
    await page.evaluate(() => {
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => {
        const bytes = await digest(...args);
        return new Promise((resolve) => { window.resume = () => resolve(bytes); });
      };
    });
    await compare(releases[0].assets[2].file.filename);
    await page.waitForFunction(() => window.resume);
    await back.click();
    await downloads.locator("#help-linux-x64").click();
    await page.evaluate(() => window.resume());
    assert.equal(await result.textContent(), "");
    await back.click();

    // Phản hồi đến trễ không được đổi file và mã kiểm tra của hướng dẫn đang mở.
    let resume;
    hold = new Promise((resolve) => { resume = resolve; });
    releases.unshift(release("0.1.2", ["linux-x64"]));
    await refresh();
    const selected = releases[1].assets.at(-1).file;
    await downloads.locator("#help-linux-x64").click();
    resume();
    await downloads.getByText("Version 0.1.2").waitFor({ state: "attached" });
    assert.equal(await retry.getAttribute("href"), selected.url);
    assert.equal(await hash.textContent(), selected.sha256);
    const [again] = await Promise.all([page.waitForEvent("download"), retry.click()]);
    assert.equal(again.suggestedFilename(), selected.filename);
    await back.click();
    assert.equal(await links.count(), 4);
    assert.match(await downloads.locator("#windows-x64 + [data-previous]").innerText(), /v0\.1\.1/);
    assert.match(await downloads.locator("#macos-x64 + [data-previous]").innerText(), /v0\.1\.1/);
    offline = true;
    await Promise.all([
      page.waitForEvent("requestfailed", (request) => request.url().endsWith("/v1/apps/emotion-studio/releases")),
      refresh(),
    ]);
    await downloads.locator("#help-linux-x64").click();
    assert.equal(await hash.textContent(), releases[0].assets[0].file.sha256);
    await back.click();
    offline = false;

    // API xác nhận đã gỡ bản đang đọc, kể cả khi mã kiểm tra trả về sau đó.
    const published = releases;
    hold = new Promise((resolve) => { resume = resolve; });
    releases = [];
    await refresh();
    await downloads.locator("#help-linux-x64").click();
    await page.evaluate(() => { delete window.resume; });
    await compare(published[0].assets[0].file.filename);
    await page.waitForFunction(() => window.resume);
    resume();
    await downloads.getByText(/no longer available/).waitFor();
    await page.evaluate(() => window.resume());
    assert.equal(await retry.getAttribute("href"), null);
    assert.ok(await verify.isDisabled());
    assert.equal(await result.textContent(), "");
    assert.equal(await links.count(), 0);
    assert.equal(await recommended.count(), 0);
    assert.equal(await unavailable.count(), 4);
    releases = published;
    await refresh();
    await downloads.getByText("Version 0.1.2").waitFor();
    await checkRecommendation();

    // Cùng nền tảng, cùng địa chỉ nhưng khác SHA-256 cũng cần chọn lại.
    hold = new Promise((resolve) => { resume = resolve; });
    releases = structuredClone(published);
    releases[0].assets[0].file.sha256 = "f".repeat(64);
    await refresh();
    await downloads.locator("#help-linux-x64").click();
    resume();
    await downloads.getByText(/no longer available/).waitFor();
    assert.equal(await links.count(), 4);
    await downloads.locator("#help-linux-x64").click();
    assert.equal(await hash.textContent(), "f".repeat(64));
    assert.ok(await verify.isEnabled());
    await page.goto(landing + "/changelog/");
    await page.getByRole("heading", { name: "0.1.2" }).waitFor();
    assert.equal(await page.locator("[data-releases] article").count(), 2);
    assert.equal(await page.locator("[data-releases] img").count(), 0);
    releases = [release("0.1.3", ["windows-x64", "linux-x64"])];
    releases[0].assets[0].file.url = "https://example.test/next.exe";
    releases[0].assets[1].file.sha256 = "incomplete";
    await visitDownloads();
    await downloads.getByText("No downloads available for this version.").waitFor();
    assert.equal(await links.count(), 0);
    assert.equal(await recommended.count(), 0);
    releases = [];
    await refresh();
    await downloads.getByText(/preparing the first release/).waitFor();
    assert.equal(await links.count(), 0);
    assert.equal(await recommended.count(), 0);
    await page.goto(landing + "/pricing/");
    await page.locator("main a[data-download]").click();
    await page.waitForURL("**/download/");
    await downloads.getByText(/preparing the first release/).waitFor();
    assert.equal(await page.locator("html.arriving").count(), 0);

    // Cả hai logo quay về cảnh đầu, kể cả khi đã cuộn xuống chân trang tải.
    for (const section of ["header", "footer"]) {
      if (section === "footer") await page.goto(landing + "/download/");
      const logo = page.locator(`${section} .brand`);
      assert.equal(await logo.getAttribute("href"), "/");
      await logo.click();
      await page.waitForURL(landing + "/");
      await page.locator(".hero .whale").waitFor();
      if (width === 375) {
        await page.waitForFunction(() => window.paperMotion.filter(name => name.startsWith("dock")).length === 5);
        assert.ok(await page.evaluate(() => window.paperReturn));
        if (await page.evaluate(() => "CSSViewTransitionRule" in window && "PageSwapEvent" in window)) {
          assert.equal(await page.evaluate(() => window.paperMotion.filter(name => name.startsWith("rip")).length), 5);
        }
        await page.locator("html.arriving, html.returning").waitFor({ state: "detached" });
      } else {
        assert.equal(await page.locator("html.arriving, html.returning").count(), 0);
        assert.equal(await page.evaluate(() => window.paperMotion.some(name => /^(dock|rip)/.test(name))), false);
      }
    }
    if (width === 375) {
      await page.goto(landing + "/download/");
      await page.locator("header .menu").click();
      await page.locator('header a[href="/#studio"]').click();
      await page.waitForURL(landing + "/#studio");
      assert.equal(await page.locator("html.arriving, html.returning").count(), 0);
      assert.equal(await page.evaluate(() => window.paperMotion.some(name => /^(dock|rip)/.test(name))), false);
    }
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`✓ ${width}px: tải file, hướng dẫn, sao chép, dự phòng, lịch sử và gỡ bản phát hành`);
  }
} finally {
  await browser.close();
}
