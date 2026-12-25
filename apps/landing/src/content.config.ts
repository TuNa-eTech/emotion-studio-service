import { Post, Release } from "@app-hub/contracts";
import { defineCollection } from "astro:content";
import type { Loader } from "astro/loaders";
import { z } from "zod";
import { APP_SLUG, apiOrigin } from "./lib/hub.ts";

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
      if (process.env.LANDING_OFFLINE === "1") {
        logger.warn("LANDING_OFFLINE=1: bỏ qua nội dung từ API");
        return;
      }
      const url = `${apiOrigin}/v1/apps/${APP_SLUG}${path}`;
      const response = await fetch(url).catch((cause: unknown) => {
        throw new Error(`Không gọi được ${url}. API đã chạy chưa?`, { cause });
      });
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
    loader: hubLoader("/releases", Release, (item) => ({ id: item.version, markdown: item.changelog })),
    schema: Release.extend({ order }),
  }),
  blog: defineCollection({ loader: hubLoader("/posts?kind=blog", Post, post), schema: Post.extend({ order }) }),
  faq: defineCollection({ loader: hubLoader("/posts?kind=faq", Post, post), schema: Post.extend({ order }) }),
};
