import type { GitHubRelease } from "@app-hub/contracts";
import { and, eq, sql } from "drizzle-orm";
import { repository, type ReleaseSource } from "../auth/github.ts";
import type { Db } from "../db/client.ts";
import { files, releaseAssets, releases } from "../db/schema/index.ts";
import { AppError, isUniqueViolation } from "../lib/errors.ts";
import { requireApp } from "./apps.ts";
import { getRelease } from "./releases.ts";

const slug = "emotion-studio";
type Asset = GitHubRelease["assets"][number];

/** Không nhận URL hay loại nội dung từ bên gửi. Không chuyển tiếp JWT tới GitHub. */
async function download(tag: string, asset: Asset) {
  const url = `https://github.com/${repository}/releases/download/${tag}/${asset.filename}`;
  const options = {
    redirect: "manual",
    headers: { "User-Agent": "Emotion-Studio-Releases", "Accept-Encoding": "identity" },
  } as const;
  let response = await fetch(url, options);
  if (response.status === 302) {
    await response.body?.cancel();
    const location = URL.parse(response.headers.get("Location") ?? "");
    if (
      !location ||
      location.origin !== "https://release-assets.githubusercontent.com" ||
      location.username ||
      location.password
    ) {
      throw new AppError("invalid_asset", "GitHub chuyển hướng đến máy chủ không hợp lệ");
    }
    response = await fetch(location.href, options);
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    throw new AppError("service_paused", `Chưa tải được ${asset.filename} từ GitHub (HTTP ${response.status})`);
  }
  const length = response.headers.get("Content-Length");
  if (length !== null && Number(length) !== asset.size) {
    await response.body.cancel();
    throw new AppError("invalid_asset", `Dung lượng ${asset.filename} không khớp`);
  }
  return response.body;
}

function contentType(name: string) {
  if (name.endsWith(".zip")) return "application/zip";
  if (name.endsWith(".tar.gz")) return "application/gzip";
  if (name.endsWith(".dmg")) return "application/x-apple-diskimage";
  return "application/octet-stream";
}

async function store(env: Env, tag: string, asset: Asset, key: string) {
  try {
    const body = await download(tag, asset);
    // R2 kiểm tra SHA-256 trong lúc nhận luồng, Worker không gom file cài đặt vào RAM.
    const object = await env.FILES.put(key, body.pipeThrough(new FixedLengthStream(asset.size)), {
      sha256: asset.sha256,
      httpMetadata: { contentType: contentType(asset.filename) },
    });
    if (
      object.size !== asset.size ||
      !object.checksums.sha256 ||
      new Uint8Array(object.checksums.sha256).toHex() !== asset.sha256
    ) {
      throw new AppError("invalid_asset", `Không xác minh được ${asset.filename}`);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("service_paused", `Không thể tải hoặc xác minh SHA-256 của ${asset.filename}`);
  }
}

/** Không sửa file cũ, bản nháp, bản do CMS tạo hay bản đã bị gỡ xuống. */
async function inspect(db: Db, appId: string, manifest: GitHubRelease, source: ReleaseSource) {
  const version = manifest.tag.slice(1);
  const release = await db
    .select()
    .from(releases)
    .where(and(eq(releases.appId, appId), eq(releases.version, version)))
    .get();
  const uploadedBy = `github:${repository}@${manifest.tag}`;
  if (!release) {
    if (source === "intel-supplement") throw new AppError("conflict", "Chưa có bản phát hành gốc");
    return { release, uploadedBy, pending: manifest.assets };
  }
  const existing = await db
    .select({ platform: releaseAssets.platform, file: files })
    .from(releaseAssets)
    .innerJoin(files, eq(files.id, releaseAssets.fileId))
    .where(eq(releaseAssets.releaseId, release.id));
  if (
    release.status !== "published" ||
    release.channel !== "stable" ||
    !existing.length ||
    existing.some(({ file }) => file.uploadedBy !== uploadedBy || file.appId !== appId || file.status !== "ready")
  ) {
    throw new AppError("conflict", "Phiên bản này đã có trong CMS và không thể cập nhật qua GitHub");
  }
  if (
    source === "intel-supplement" &&
    !["macos-arm64", "windows-x64", "linux-x64"].every((name) => existing.some(({ platform }) => platform === name))
  ) {
    throw new AppError("conflict", "Cần đủ ba file gốc trước khi bổ sung bản Mac Intel");
  }
  const pending = manifest.assets.filter((asset) => {
    const file = existing.find(({ platform }) => platform === asset.platform)?.file;
    if (!file) return true;
    if (file.sha256 !== asset.sha256 || file.size !== asset.size || file.filename !== asset.filename) {
      throw new AppError("conflict", `Đã công bố file cho ${asset.platform}. Hãy tạo phiên bản mới.`);
    }
    return false;
  });
  return { release, uploadedBy, pending };
}

export async function publishGitHubRelease(env: Env, db: Db, manifest: GitHubRelease, source: ReleaseSource) {
  const { id: appId } = await requireApp(db, slug);
  const { release, uploadedBy, pending } = await inspect(db, appId, manifest, source);
  if (release && !pending.length) return getRelease(db, appId, release.id, env.API_ORIGIN);
  const id = release?.id ?? crypto.randomUUID();
  const staged = pending.map((asset) => {
    const fileId = crypto.randomUUID();
    return { asset, fileId, key: `${slug}/github/${manifest.tag}/${fileId}` };
  });
  const cleanup = () => env.FILES.delete(staged.map(({ key }) => key));
  try {
    for (const { asset, key } of staged) await store(env, manifest.tag, asset, key);
  } catch (error) {
    await cleanup();
    throw error;
  }

  // D1 công bố cả bộ cùng lúc. Nếu CMS vừa gỡ, truy vấn con trả NULL và hủy cả batch.
  const insertFiles = db.insert(files).values(
    staged.map(({ asset, fileId, key }) => ({
      appId,
      id: fileId,
      key,
      uploadedBy,
      filename: asset.filename,
      contentType: contentType(asset.filename),
      sha256: asset.sha256,
      size: asset.size,
      status: "ready" as const,
    })),
  );
  const insertAssets = db.insert(releaseAssets).values(
    staged.map(({ asset, fileId }) => ({
      releaseId: sql`(SELECT id FROM releases WHERE id = ${id} AND appId = ${appId} AND status = 'published')`,
      fileId,
      platform: asset.platform,
    })),
  );
  try {
    if (release) {
      await db.batch([insertFiles, insertAssets]);
    } else {
      const create = db.insert(releases).values({
        id,
        appId,
        version: manifest.tag.slice(1),
        changelog: manifest.changelog,
        channel: "stable",
        status: "published",
        publishedAt: new Date(),
      });
      await db.batch([create, insertFiles, insertAssets]);
    }
  } catch (error) {
    // Mất phản hồi D1 chưa chắc là rollback. Chỉ dọn file khi biết chắc không có bản ghi.
    if (isUniqueViolation(error) || (error instanceof Error && error.message.includes("NOT NULL constraint failed"))) {
      await cleanup();
      const winner = await inspect(db, appId, manifest, source);
      if (winner.release && !winner.pending.length) return getRelease(db, appId, winner.release.id, env.API_ORIGIN);
      throw new AppError("conflict", "Phiên bản vừa thay đổi, hãy thử lại");
    }
    throw error;
  }
  return getRelease(db, appId, id, env.API_ORIGIN);
}
