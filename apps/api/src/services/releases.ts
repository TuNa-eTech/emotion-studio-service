import type { Channel, CreateRelease, Platform, Release, UpdateRelease } from "@app-hub/contracts";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { releaseAssets, releases } from "../db/schema/index.ts";
import { AppError, notFound, orConflict } from "../lib/errors.ts";
import { loadStoredFiles, requireReadyFile } from "./files.ts";

type ReleaseRow = typeof releases.$inferSelect;

async function withAssets(db: Db, rows: ReleaseRow[], apiOrigin: string): Promise<Release[]> {
  if (rows.length === 0) return [];
  const assets = await db
    .select()
    .from(releaseAssets)
    .where(
      inArray(
        releaseAssets.releaseId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(releaseAssets.platform);
  const stored = await loadStoredFiles(
    db,
    assets.map((asset) => asset.fileId),
    apiOrigin,
  );
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    channel: row.channel,
    status: row.status,
    changelog: row.changelog,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    assets: assets.flatMap((asset) => {
      const file = stored.get(asset.fileId);
      return asset.releaseId === row.id && file ? [{ platform: asset.platform, file }] : [];
    }),
  }));
}

async function find(db: Db, where: SQL | undefined, apiOrigin: string, limit = 50): Promise<Release[]> {
  const rows = await db
    .select()
    .from(releases)
    .where(where)
    .orderBy(desc(releases.publishedAt), desc(releases.createdAt))
    .limit(limit);
  return withAssets(db, rows, apiOrigin);
}

async function requireRelease(db: Db, appId: string, id: string): Promise<ReleaseRow> {
  const row = await db
    .select()
    .from(releases)
    .where(and(eq(releases.id, id), eq(releases.appId, appId)))
    .get();
  if (!row) throw notFound("bản phát hành");
  return row;
}

/**
 * App đã cài đối chiếu SHA-256 theo số phiên bản. Vì vậy một phiên bản từng công bố,
 * kể cả đã gỡ xuống, không được đổi file hay xóa đi để dùng lại số.
 */
async function requireNeverPublished(db: Db, appId: string, id: string): Promise<void> {
  const row = await requireRelease(db, appId, id);
  if (row.status !== "draft" || row.publishedAt) {
    throw new AppError("invalid_state", "Phiên bản này từng được công bố. Hãy tạo phiên bản mới.");
  }
}

export const listReleases = (db: Db, appId: string, apiOrigin: string) =>
  find(db, eq(releases.appId, appId), apiOrigin);

const published = (appId: string, channel: Channel) =>
  and(eq(releases.appId, appId), eq(releases.channel, channel), eq(releases.status, "published"));

export const listPublishedReleases = (db: Db, appId: string, channel: Channel, apiOrigin: string) =>
  find(db, published(appId, channel), apiOrigin);

/** "Mới nhất" tính theo thời điểm công bố, không so số phiên bản. */
export async function latestRelease(
  db: Db,
  appId: string,
  channel: Channel,
  apiOrigin: string,
  platform?: Platform,
): Promise<Release> {
  // Khi một nền tảng chưa build xong, nút tải vẫn lấy được bản trước của chính nền tảng đó.
  const available =
    platform &&
    inArray(
      releases.id,
      db.select({ id: releaseAssets.releaseId }).from(releaseAssets).where(eq(releaseAssets.platform, platform)),
    );
  const [release] = await find(db, and(published(appId, channel), available), apiOrigin, 1);
  if (!release) throw notFound("bản phát hành nào đã công bố");
  return release;
}

export async function getRelease(db: Db, appId: string, id: string, apiOrigin: string): Promise<Release> {
  const [release] = await withAssets(db, [await requireRelease(db, appId, id)], apiOrigin);
  if (!release) throw notFound("bản phát hành");
  return release;
}

export async function createRelease(db: Db, appId: string, input: CreateRelease, apiOrigin: string): Promise<Release> {
  const row = await orConflict(
    db
      .insert(releases)
      .values({ ...input, appId })
      .returning()
      .get(),
    `Phiên bản ${input.version} đã có`,
  );
  return getRelease(db, appId, row.id, apiOrigin);
}

export async function updateRelease(
  db: Db,
  appId: string,
  id: string,
  input: UpdateRelease,
  apiOrigin: string,
): Promise<Release> {
  const current = await getRelease(db, appId, id, apiOrigin);
  const publishing = input.status === "published" && current.status === "draft";
  if (publishing && current.assets.length === 0) {
    throw new AppError("invalid_state", "Cần ít nhất một file cài đặt trước khi công bố");
  }
  await db
    .update(releases)
    // Gỡ một bản lỗi rồi công bố lại thì giữ ngày cũ, để nó không nhảy lên trên bản mới hơn.
    .set({ ...input, ...(publishing && !current.publishedAt && { publishedAt: new Date() }), updatedAt: new Date() })
    .where(eq(releases.id, id));
  return getRelease(db, appId, id, apiOrigin);
}

export async function deleteRelease(db: Db, appId: string, id: string): Promise<void> {
  await requireNeverPublished(db, appId, id);
  await db.delete(releases).where(eq(releases.id, id));
}

export async function setReleaseAsset(
  db: Db,
  appId: string,
  id: string,
  platform: Platform,
  fileId: string,
  apiOrigin: string,
): Promise<Release> {
  await requireNeverPublished(db, appId, id);
  await requireReadyFile(db, appId, fileId);
  await db
    .insert(releaseAssets)
    .values({ releaseId: id, platform, fileId })
    .onConflictDoUpdate({ target: [releaseAssets.releaseId, releaseAssets.platform], set: { fileId } });
  return getRelease(db, appId, id, apiOrigin);
}
