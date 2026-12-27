import { Post, Release } from "@app-hub/contracts";
import { defineCollection } from "astro:content";
import type { Loader } from "astro/loaders";
import { z } from "zod";
import { landingDevOffline } from "../../../config/dev.ts";
import { APP_SLUG, apiOrigin } from "./lib/hub.ts";

/** `pnpm dev` bật ba app cùng lúc nên API có thể lên sau. Lúc build thì không chờ. */
const API_START_TIMEOUT = import.meta.env.DEV ? 30_000 : 0;
// Không để lựa chọn xem thử offline trên máy cá nhân làm trống nội dung khi deploy.
const offline = process.env.LANDING_OFFLINE === undefined
  ? import.meta.env.DEV && landingDevOffline
  : process.env.LANDING_OFFLINE === "1";

async function fetchFromApi(url: string): Promise<Response> {
  const deadline = Date.now() + API_START_TIMEOUT;
  while (true) {
    try {
      return await fetch(url);
    } catch (cause) {
      if (Date.now() >= deadline) throw new Error(`Không gọi được ${url}. API đã chạy chưa?`, { cause });
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

/**
 * Lấy nội dung đã công bố từ API lúc build. API lỗi thì build dừng, để không đưa lên một trang trống.
 * CI chỉ cần kiểm tra mã nguồn nên đặt LANDING_OFFLINE=1 và build với nội dung rỗng.
 */
function hubLoader<T extends { id: string }>(
  path: string,
  schema: z.ZodType<T>,
  entry: (item: T) => { id: string; markdown: string },
): Loader {
  return {
    name: "app-hub",
    async load({ store, logger, parseData, renderMarkdown }) {
      store.clear();
      if (offline) {
        logger.warn("LANDING_OFFLINE=1: bỏ qua nội dung từ API");
        return;
      }
      const url = `${apiOrigin}/v1/apps/${APP_SLUG}${path}`;
      const response = await fetchFromApi(url);
      if (!response.ok) throw new Error(`${url} trả về ${response.status}: ${await response.text()}`);

      for (const [order, item] of z.array(schema).parse(await response.json()).entries()) {
        const { id, markdown } = entry(item);
        const data = await parseData({ id, data: { ...item, order } });
        store.set({ id, data, rendered: await renderMarkdown(markdown) });
      }
    },
  };
}

/** API trả mới nhất trước; giữ lại thứ tự đó vì kho nội dung của Astro không có thứ tự. */
const order = z.number();
const post = (item: Post) => ({ id: item.slug, markdown: item.body });

export const collections = {
  releases: defineCollection({
    // Ghi chú có thể đến từ GitHub. Không chèn thẻ HTML trong ghi chú vào trang tĩnh.
    loader: hubLoader("/releases", Release, (item) => ({ id: item.version, markdown: item.changelog.replaceAll("<", "&lt;") })),
    schema: Release.extend({ order }),
  }),
  blog: defineCollection({ loader: hubLoader("/posts?kind=blog", Post, post), schema: Post.extend({ order }) }),
  faq: defineCollection({ loader: hubLoader("/posts?kind=faq", Post, post), schema: Post.extend({ order }) }),
};
