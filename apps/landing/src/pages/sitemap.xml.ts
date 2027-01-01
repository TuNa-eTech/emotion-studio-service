import type { APIRoute } from "astro";
import { getBlogEntries } from "../lib/guides.ts";
import { legalLinks } from "../lib/legal.ts";

export const GET: APIRoute = async ({ site }) => {
  // Chỉ liệt kê các trang công khai. Dùng cùng danh sách bài với getStaticPaths của blog.
  const entries = await getBlogEntries();
  const paths = [
    "/", "/demo/", "/download/", "/pricing/", "/changelog/", "/blog/",
    ...entries.map(({ id }) => `/blog/${encodeURIComponent(id)}/`),
    ...legalLinks.map(({ href }) => href),
  ];
  const urls = paths.map(path => `  <url><loc>${new URL(path, site).href}</loc></url>`);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
