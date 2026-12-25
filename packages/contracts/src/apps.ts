import { z } from "zod";
import { Id, Slug, Timestamp } from "./common.ts";

export const App = z
  .object({
    id: Id,
    slug: Slug,
    name: z.string(),
    tagline: z.string(),
    createdAt: Timestamp,
  })
  .meta({ id: "App" });
export type App = z.infer<typeof App>;

export const CreateApp = z
  .object({
    slug: Slug,
    name: z.string().trim().min(1).max(80),
    tagline: z.string().trim().max(200),
  })
  .meta({ id: "CreateApp" });
export type CreateApp = z.infer<typeof CreateApp>;

/** Slug nằm trong URL mà app đã phát hành gọi tới, nên không cho sửa. */
export const UpdateApp = CreateApp.omit({ slug: true }).partial().meta({ id: "UpdateApp" });
export type UpdateApp = z.infer<typeof UpdateApp>;
