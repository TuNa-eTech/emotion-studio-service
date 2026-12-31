// Kiểm tra trang công khai từ bên ngoài, không cần quyền Cloudflare.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { legal, legalLinks } from "../apps/landing/src/lib/legal.ts";
import { environmentFor } from "../config/environments.ts";

const { siteOrigin } = environmentFor("production");

async function get(path: string, redirect: "error" | "follow" = "follow") {
  const res = await fetch(new URL(path, siteOrigin), { redirect, signal: AbortSignal.timeout(15_000) });
  assert.equal(res.status, 200, `${path} trả về ${res.status}`);
  assert.equal(new URL(res.url).origin, siteOrigin);
  const body = await res.text();
  console.log(`✓ ${path} HTTP ${res.status}`);
  return body;
}

for (const { href } of legalLinks) {
  const page = await get(href);
  assert.ok(page.includes(`href="mailto:${legal.contactEmail}"`));
  assert.ok(page.includes(`datetime="${legal.effectiveDate}"`));
  assert.ok(page.includes(`href="${href}" aria-current="page"`), `Sai trang chính sách tại ${href}`);
  assert.doesNotMatch(page, /<mark\b|noindex|this is a draft/i);
}
const home = await get("/");
assert.match(home, /poster="\/reel\/sun\.webp"/);
assert.match(home, /aria-label="Showreel timeline"/);
assert.match(home, /youtube-nocookie\.com\/embed\/[\w-]{11}\?/);
assert.match(home, /"@type":"WebSite"/);
assert.ok((await get("/robots.txt")).includes(`Sitemap: ${siteOrigin}/sitemap.xml`));
const sitemap = await get("/sitemap.xml");
assert.doesNotMatch(sitemap, /\/(profile|device)\/|404\.html|google.*\.html|#/);
const blog = await get("/blog/");
for (const slug of ["edit-video-with-ai-chat", "reframe-video-for-shorts", "export-4k-mp4"]) {
  const path = `/blog/${slug}/`;
  assert.ok(blog.includes(`href="${path}"`));
  assert.ok(sitemap.includes(`<loc>${siteOrigin}${path}</loc>`));
  const post = await get(path, "error");
  assert.ok(post.includes(`rel="canonical" href="${siteOrigin}${path}"`));
  assert.match(post, /"@type":"BlogPosting"/);
}
// Kiểm tra cả tệp JS mà trang thực sự tham chiếu để phát hiện HTML cũ hoặc thiếu trình phát sau khi deploy.
const scripts = [...home.matchAll(/<script\b[^>]*\bsrc="(\/_astro\/[^"]+\.js)"/g)];
const sources = await Promise.all(scripts.map(([, path]) => get(path!)));
assert.ok([home, ...sources].some(source => source.includes("Pause showreel") && source.includes("currentTime")),
  "Trang chủ chưa tải mã điều khiển timeline");
assert.match(await get("/download/"), /src="\/reel\/peak\.webp"/);
assert.match(await get("/pricing/"), /href="\/refunds\/"/);
assert.match(await get("/profile/"), /noindex/);
const verification = "/googlef3be232bd59640f7.html";
assert.equal(await get(verification, "error"), readFileSync(new URL(`../apps/landing/public${verification}`, import.meta.url), "utf8"));
