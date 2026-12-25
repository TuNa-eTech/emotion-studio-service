import { z } from "zod";
import { Id, PublishStatus, Timestamp } from "./common.ts";
import { StoredFile } from "./files.ts";

export const Channel = z.enum(["stable", "beta"]);
export type Channel = z.infer<typeof Channel>;

export const Platform = z.enum(["macos-arm64", "macos-x64", "windows-x64", "linux-x64"]);
export type Platform = z.infer<typeof Platform>;

export const Version = z
  .string()
  .max(40)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, "Dạng 1.2.3 hoặc 1.2.3-beta.1");

export const ReleaseAsset = z
  .object({ platform: Platform, file: StoredFile })
  .meta({ id: "ReleaseAsset" });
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

export const UpdateRelease = z
  .object({ changelog: z.string().max(50_000), status: PublishStatus })
  .partial()
  .meta({ id: "UpdateRelease" });
export type UpdateRelease = z.infer<typeof UpdateRelease>;

export const SetReleaseAsset = z.object({ fileId: Id }).meta({ id: "SetReleaseAsset" });
export type SetReleaseAsset = z.infer<typeof SetReleaseAsset>;
