import type { Platform } from "@app-hub/contracts";

interface Device {
  os: "macos" | "windows" | "linux";
  platform?: Platform;
}

interface Browser {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  userAgentData?: {
    mobile?: boolean;
    platform?: string;
    getHighEntropyValues?(hints: string[]): Promise<{ architecture?: string; bitness?: string }>;
  };
}

/** Chỉ gợi ý bản cài khi xác định được CPU. Mọi thông tin được xử lý ngay trong trình duyệt. */
export async function detectDevice(browser: Browser = globalThis.navigator): Promise<Device | undefined> {
  if (!browser) return;
  const hints = browser.userAgentData;
  const agent = `${browser.userAgent} ${browser.platform ?? ""}`;
  if (hints?.mobile || /\b(Android|iPhone|iPad|iPod|Mobile|Tablet|CrOS)\b/i.test(agent)) return;

  const system = hints?.platform || agent;
  let os: Device["os"];
  if (/\b(macOS|Macintosh|MacIntel|Mac OS X)\b/i.test(system)) {
    // iPad ở chế độ máy tính có thể tự nhận là MacIntel.
    if ((browser.maxTouchPoints ?? 0) > 1) return;
    os = "macos";
  } else if (/\b(Windows|Win32|Win64)\b/i.test(system)) os = "windows";
  else if (/\bLinux\b/i.test(system)) os = "linux";
  else return;

  if (hints?.getHighEntropyValues) {
    try {
      const { architecture, bitness } = await hints.getHighEntropyValues(["architecture", "bitness"]);
      if (bitness === "32") return;
      if (!architecture) return { os };
      if (architecture === "arm" || architecture === "arm64") {
        return os === "macos" ? { os, platform: "macos-arm64" } : undefined;
      }
      if (architecture !== "x86") return;
      if (bitness !== "64") return { os };
    } catch {
      return { os };
    }
  } else {
    // Cả hai dòng Mac đều có thể báo Intel. Chromium cũng có thể báo x64 trên máy ARM.
    if (os === "macos") return { os };
    if (/\b(arm\w*|aarch64|i[3-6]86)\b/i.test(agent)) return;
    if (hints || /\b(Chrome|Chromium|Edg)\//i.test(agent) || !/\b(x86_64|amd64|x64)\b/i.test(agent)) return { os };
  }
  return { os, platform: `${os}-x64` };
}
