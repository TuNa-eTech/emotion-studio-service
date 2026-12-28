import type { Platform, Release } from "@app-hub/contracts";
import { apiOrigin, PLATFORM_NAMES } from "./hub.ts";

// Chỉ hiển thị mã kiểm tra cùng URL cố định của chính file đó, kể cả lúc dùng HTML tĩnh.
export function downloadFor(releases: Release[], platform: Platform) {
  const release = releases.find((item) => item.assets.some((asset) => asset.platform === platform));
  const file = release?.assets.find((asset) => asset.platform === platform)?.file;
  if (
    !release || !file || file.size <= 0 ||
    file.url !== `${apiOrigin}/files/${file.id}/${encodeURIComponent(file.filename)}` ||
    !/^[a-f0-9]{64}$/i.test(file.sha256)
  ) return;

  const label = platform === "linux-x64" && file.filename.endsWith(".deb") ? "Ubuntu 24.04 (x64)" : PLATFORM_NAMES[platform];
  return { file, label, previous: release !== releases[0] ? ` (v${release.version})` : "" };
}

export function installerInfo({ filename, size }: { filename: string; size: number }) {
  const format = filename.endsWith(".tar.gz") ? "TAR.GZ" : filename.split(".").pop()?.toUpperCase();
  const unit = size < 1000 ? 0 : size < 1e6 ? 1 : size < 1e9 ? 2 : 3;
  const amount = (size / 1000 ** unit).toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${format} · ${amount} ${["B", "KB", "MB", "GB"][unit]}`;
}

export function guideFor(platform: string, filename: string) {
  if (platform.startsWith("macos-")) return filename.endsWith(".zip") ? "mac-zip" : "mac";
  if (platform === "windows-x64") return filename.endsWith(".zip") ? "win-zip" : "win";
  if (filename.endsWith(".deb")) return "ubuntu";
  return filename.endsWith(".AppImage") ? "app-image" : "archive";
}

// Web Crypto đọc cả file vào RAM. Từ chối kích thước sai trước khi cấp bộ nhớ.
export async function checkInstaller(file: File, size: number, sha256: string) {
  const mismatch = "This file doesn’t match. Don’t open it. Download the installer again.";
  if (file.size !== size) return mismatch;
  if (size > 256 * 1024 * 1024) return "This file is too large to check here. Compare its SHA-256 manually.";
  try {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return hex === sha256.toLowerCase() ? "File matches this release." : mismatch;
  } catch {
    return "Couldn’t check this file. Try again or compare its SHA-256 manually.";
  }
}
