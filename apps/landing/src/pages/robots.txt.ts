import type { APIRoute } from "astro";

export const GET: APIRoute = ({ site }) => {
  // Cho phép đọc thẻ noindex trên trang tài khoản, đăng nhập và môi trường staging.
  const sitemap = import.meta.env.MODE === "staging" ? "" : `Sitemap: ${new URL("/sitemap.xml", site)}\n`;
  return new Response(`User-agent: *\nAllow: /\n${sitemap}`, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
};
