import { z } from "zod";
import { Id, PublishStatus, Timestamp } from "./common.ts";
import { CreateUpload, StoredFile } from "./files.ts";

export const Channel = z.enum(["stable", "beta"]);
export type Channel = z.infer<typeof Channel>;

export const Platform = z.enum(["macos-arm64", "macos-x64", "windows-x64", "linux-x64"]);
export type Platform = z.infer<typeof Platform>;

export const Version = z
  .string()
  .max(40)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "Dạng 1.2.3 hoặc 1.2.3-beta.1");

export const ReleaseAsset = z.object({ platform: Platform, file: StoredFile }).meta({ id: "ReleaseAsset" });
export type ReleaseAsset = z.infer<typeof ReleaseAsset>;

export const Release = z
  .object({
    id: Id,
    version: Version,
    channel: Channel,
    status: PublishStatus,
    changelog: z.string(),
    publishedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    assets: z.array(ReleaseAsset),
  })
  .meta({ id: "Release" });
export type Release = z.infer<typeof Release>;

export const CreateRelease = z
  .object({ version: Version, channel: Channel, changelog: z.string().max(50_000) })
  .meta({ id: "CreateRelease" });
export type CreateRelease = z.infer<typeof CreateRelease>;

const extensions = {
  "macos-arm64": [".dmg", ".zip"],
  "macos-x64": [".dmg"],
  "windows-x64": [".zip", ".exe", ".msi"],
  "linux-x64": [".tar.gz", ".zip", ".AppImage", ".deb"],
};

export const GitHubRelease = z
  .strictObject({
    tag: z
      .string()
      .max(41)
      .regex(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "Tag phải có dạng v1.2.3"),
    changelog: CreateRelease.shape.changelog,
    assets: z
      .array(
        z.strictObject({
          platform: Platform,
          filename: CreateUpload.shape.filename,
          sha256: CreateUpload.shape.sha256,
          size: CreateUpload.shape.size.max(2 * 1024 * 1024 * 1024),
        }),
      )
      .min(1)
      .max(Platform.options.length),
  })
  .refine(({ assets }) => new Set(assets.map(({ platform }) => platform)).size === assets.length, "Trùng nền tảng")
  .refine(
    ({ tag, assets }) =>
      assets.every(({ platform, filename }) =>
        extensions[platform].some((ext) => filename === `Emotion-Studio-${tag.slice(1)}-${platform}${ext}`),
      ),
    "Tên file không khớp với phiên bản hoặc nền tảng",
  )
  .meta({ id: "GitHubRelease" });
export type GitHubRelease = z.infer<typeof GitHubRelease>;

export const UpdateRelease = z
  .object({ changelog: z.string().max(50_000), status: PublishStatus })
  .partial()
  .meta({ id: "UpdateRelease" });
export type UpdateRelease = z.infer<typeof UpdateRelease>;

export const SetReleaseAsset = z.object({ fileId: Id }).meta({ id: "SetReleaseAsset" });
export type SetReleaseAsset = z.infer<typeof SetReleaseAsset>;
