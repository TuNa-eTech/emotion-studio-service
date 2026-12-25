import { z } from "zod";
import { Id, PublishStatus, Slug, Timestamp } from "./common.ts";

export const PostKind = z.enum(["blog", "faq"]);
export type PostKind = z.infer<typeof PostKind>;

export const Post = z
  .object({
    id: Id,
    kind: PostKind,
    slug: Slug,
    title: z.string(),
    excerpt: z.string(),
    /** Markdown. */
    body: z.string(),
    status: PublishStatus,
    publishedAt: Timestamp.nullable(),
    updatedAt: Timestamp,
  })
  .meta({ id: "Post" });
export type Post = z.infer<typeof Post>;

export const CreatePost = z
  .object({
    kind: PostKind,
    slug: Slug,
    title: z.string().trim().min(1).max(200),
    excerpt: z.string().trim().max(300),
    body: z.string().max(200_000),
  })
  .meta({ id: "CreatePost" });
export type CreatePost = z.infer<typeof CreatePost>;

export const UpdatePost = CreatePost.omit({ kind: true })
  .extend({ status: PublishStatus })
  .partial()
  .meta({ id: "UpdatePost" });
export type UpdatePost = z.infer<typeof UpdatePost>;
