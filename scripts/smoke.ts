/**
 * `pnpm smoke`: chạy luồng chính qua cả ba app thật, trên cổng và dữ liệu riêng.
 * Bắt những lỗi mà test từng phần không thấy: migrate, service binding, CORS, landing đọc API.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { CreditBalance, Entitlement, User } from "../packages/contracts/src/index.ts";

const temp = mkdtempSync(join(tmpdir(), "app-hub-smoke-"));
const env = { DEV_PORT_OFFSET: "1000", DEV_STATE_DIR: temp, CLOUDFLARE_DEV_REGISTRY_PATH: join(temp, "registry"), LANDING_OFFLINE: "0" };
// Phải đặt trước khi nạp config, vì các địa chỉ local được tính lúc nạp.
Object.assign(process.env, env);

const { environmentFor } = await import("../config/environments.ts");
const { APP, createHub, seed, TESTER } = await import("./lib/hub.ts");
const { ensureDevVars, pnpm, withServers } = await import("./lib/servers.ts");

const environment = environmentFor("development");
const { apiOrigin, cmsOrigin, siteOrigin } = environment;
const hub = createHub(environment);

async function check(name: string, run: () => Promise<void> | void): Promise<void> {
  const start = performance.now();
  try {
    await run();
  } catch (error) {
    console.error(`✗ ${name}`);
    throw error;
  }
  console.log(`✓ ${name} (${((performance.now() - start) / 1000).toFixed(1)}s)`);
}

ensureDevVars();
try {
  await check("tạo database từ migration", () => pnpm(["db:migrate"]));

  await withServers({ api: apiOrigin, cms: cmsOrigin }, env, async () => {
    // Lớn hơn một phần 16 MB, để đi qua đường tải lên nhiều phần.
    const installer = new Uint8Array(randomBytes(17 * 1024 * 1024));
    const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
    const checksum = sha256(installer);
    let installerUrl = "";
    let token = "";

    await check("CMS tạo nội dung, tải file lên và công bố", async () => {
      token = await seed(hub, installer);
    });

    await check("link tải công khai trả về đúng file", async () => {
      const response = await fetch(`${apiOrigin}/v1/apps/${APP}/download/macos-arm64`);
      assert.equal(response.status, 200);
      installerUrl = response.url;
      assert.ok(installerUrl.startsWith(`${apiOrigin}/files/`));
      assert.equal(sha256(new Uint8Array(await response.arrayBuffer())), checksum);
    });

    await check("landing build được với nội dung từ API", async () => {
      const out = join(temp, "landing");
      await pnpm(["--filter", "@app-hub/landing", "exec", "astro", "build", "--mode", "development", "--outDir", out]);
      const page = (path: string) => readFileSync(join(out, path, "index.html"), "utf8");
      const downloads = page("download");
      assert.ok(downloads.includes(`href="${installerUrl}"`));
      assert.ok(downloads.includes(`data-sha256="${checksum}"`));
      assert.match(page(""), /<a\b[^>]*href="\/download\/"/);
      assert.doesNotMatch(page(""), /id="downloads"/);
      assert.match(page(""), /Câu hỏi mẫu\?/);
      assert.match(page("changelog"), /Bản mẫu đầu tiên/);
      assert.match(page("blog/bai-mau"), /Bài viết mẫu/);
      assert.ok(readFileSync(join(out, "robots.txt"), "utf8").includes(`Sitemap: ${siteOrigin}/sitemap.xml`));
      const sitemap = readFileSync(join(out, "sitemap.xml"), "utf8");
      const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(match => match[1]);
      assert.equal(new Set(urls).size, urls.length);
      assert.doesNotMatch(sitemap, /\/(profile|device)\/|404\.html|google.*\.html|#/);
      for (const slug of ["bai-mau", "edit-video-with-ai-chat", "reframe-video-for-shorts", "export-4k-mp4"]) {
        const path = `/blog/${slug}/`;
        assert.ok(urls.includes(siteOrigin + path));
        assert.ok(page("blog").includes(`href="${path}"`));
        const post = page(`blog/${slug}`);
        assert.ok(post.includes(`rel="canonical" href="${siteOrigin}${path}"`));
        assert.match(post, /"@type":"BlogPosting"/);
      }
      assert.match(page(""), /"@type":"WebSite"/);
      assert.match(page(""), /href="\/blog\/edit-video-with-ai-chat\/"/);
      assert.match(page(""), /poster="\/reel\/sun\.webp"/);
      assert.match(page(""), /aria-label="Showreel timeline"/);
      assert.match(page(""), /id="agents"/);
      assert.match(page(""), /<template[^>]*>\s*<iframe[^>]*src="https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}\?/);
      assert.match(downloads, /src="\/reel\/peak\.webp"/);
      assert.doesNotMatch(page(""), /href="\/(pricing|blog|changelog|terms|privacy|refunds)"/);
      // Giá và trạng thái bán đến từ API, không chép tay trong landing.
      assert.match(page("pricing"), /data-live="pro-price"[^>]*>\$9\.99</);
      assert.match(page("pricing"), /data-on-sale hidden/);
      for (const path of ["terms", "privacy", "refunds"]) {
        const html = page(path);
        assert.match(html, /href="mailto:contact@emotionstudio\.dev"/);
        assert.match(html, /<time datetime="\d{4}-\d{2}-\d{2}"/);
        assert.doesNotMatch(html, /<mark\b|noindex|this is a draft/i);
      }
      for (const path of ["", "download", "blog", "blog/bai-mau", "changelog", "profile"]) {
        const html = page(path);
        assert.match(html, /data-account-trigger/);
        assert.match(html, /href="\/profile\/"/);
        assert.match(html, /data-step="email"/);
        assert.doesNotMatch(html, /data-step="code"/);
      }
      const profile = page("profile");
      assert.match(profile, /content="noindex"/);
      assert.match(profile, /data-plan/);
      assert.match(profile, /data-credits/);
      assert.match(profile, /data-sign-out/);
      assert.ok(!profile.includes(TESTER));
      assert.ok(page("device").includes(`data-api="${apiOrigin}"`));
      assert.match(page("device"), /data-step="code"/);
      assert.match(page("device"), /data-step="confirm"/);
      assert.doesNotMatch(page("device"), /data-account-trigger/);
    });

    await check("trình duyệt ở landing được phép gọi API đăng nhập", async () => {
      const response = await fetch(`${apiOrigin}/auth/device/approve`, {
        method: "OPTIONS",
        headers: {
          Origin: siteOrigin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      });
      assert.equal(response.headers.get("access-control-allow-origin"), siteOrigin);
      assert.equal(response.headers.get("access-control-allow-credentials"), "true");
    });

    await check("app desktop đăng nhập và nhận license, credit", async () => {
      const client_id = "emotion-studio";
      const code = await hub.auth<{ device_code: string; user_code: string }>("/device/code", { client_id });
      await hub.api(`/auth/device?user_code=${code.user_code}`, token);
      await hub.auth("/device/approve", { userCode: code.user_code }, token);
      const { access_token } = await hub.auth<{ access_token: string }>("/device/token", {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code.device_code,
        client_id,
      });
      const me = "/v1/me";
      assert.equal((await hub.api<User>(me, access_token)).email, TESTER);
      assert.equal((await hub.api<Entitlement>(`${me}/apps/${APP}/entitlement`, access_token)).plan, "pro");
      assert.equal((await hub.api<CreditBalance>(`${me}/apps/${APP}/credits`, access_token)).balance, 10_000);
    });
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
