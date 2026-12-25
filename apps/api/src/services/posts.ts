import type { CreatePost, Post, PostKind, UpdatePost } from "@app-hub/contracts";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { posts } from "../db/schema/index.ts";
import { notFound, orConflict } from "../lib/errors.ts";

const toPost = (row: typeof posts.$inferSelect): Post => ({
  id: row.id,
  kind: row.kind,
  slug: row.slug,
  title: row.title,
  excerpt: row.excerpt,
  body: row.body,
  status: row.status,
  publishedAt: row.publishedAt?.toISOString() ?? null,
  updatedAt: row.updatedAt.toISOString(),
});

const DUPLICATE_SLUG = "Slug này đã có bài khác dùng";

export async function listPosts(db: Db, appId: string): Promise<Post[]> {
  return (await db.select().from(posts).where(eq(posts.appId, appId)).orderBy(desc(posts.updatedAt))).map(toPost);
}

export async function listPublishedPosts(db: Db, appId: string, kind: PostKind): Promise<Post[]> {
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.appId, appId), eq(posts.kind, kind), eq(posts.status, "published")))
    .orderBy(desc(posts.publishedAt));
  return rows.map(toPost);
}

export async function getPost(db: Db, appId: string, id: string): Promise<Post> {
  const row = await db
    .select()
    .from(posts)
    .where(and(eq(posts.id, id), eq(posts.appId, appId)))
    .get();
  if (!row) throw notFound("bài viết");
  return toPost(row);
}

export async function createPost(db: Db, appId: string, input: CreatePost): Promise<Post> {
  return toPost(
    await orConflict(
      db
        .insert(posts)
        .values({ ...input, appId })
        .returning()
        .get(),
      DUPLICATE_SLUG,
    ),
  );
}

export async function updatePost(db: Db, appId: string, id: string, input: UpdatePost): Promise<Post> {
  const current = await getPost(db, appId, id);
  const firstPublish = input.status === "published" && !current.publishedAt;
  const row = await orConflict(
    db
      .update(posts)
      .set({ ...input, ...(firstPublish && { publishedAt: new Date() }), updatedAt: new Date() })
      .where(eq(posts.id, id))
      .returning()
      .get(),
    DUPLICATE_SLUG,
  );
  return toPost(row);
}

export async function deletePost(db: Db, appId: string, id: string): Promise<void> {
  await getPost(db, appId, id);
  await db.delete(posts).where(eq(posts.id, id));
}
