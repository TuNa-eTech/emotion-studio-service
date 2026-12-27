import { Release } from "@app-hub/contracts";
import { apiOrigin, APP_SLUG } from "./hub.ts";

/** Giữ nguyên HTML lúc build nếu API tạm thời không truy cập được. */
export async function liveReleases() {
  const response = await fetch(`${apiOrigin}/v1/apps/${APP_SLUG}/releases`, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Chưa tải được các bản phát hành");
  return Release.array().parse(await response.json());
}
