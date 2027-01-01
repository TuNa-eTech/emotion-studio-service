import { getEntry } from "astro:content";
import { offlinePlans } from "./plans.ts";

/** Giá lúc build. Chỉ gọi trong phần đầu trang `.astro`. */
export const buildPlans = async () => (await getEntry("plans", "current"))?.data ?? offlinePlans;
