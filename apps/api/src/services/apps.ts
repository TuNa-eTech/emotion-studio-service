import type { App, CreateApp, UpdateApp } from "@app-hub/contracts";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { apps } from "../db/schema/index.ts";
import { notFound, orConflict } from "../lib/errors.ts";

type AppRow = typeof apps.$inferSelect;

export const toApp = (row: AppRow): App => ({
  id: row.id,
  slug: row.slug,
  name: row.name,
  tagline: row.tagline,
  createdAt: row.createdAt.toISOString(),
});

export async function listApps(db: Db): Promise<App[]> {
  return (await db.select().from(apps).orderBy(apps.name)).map(toApp);
}

/** Mọi dữ liệu đều thuộc một app, nên hầu hết route bắt đầu bằng hàm này. */
export async function requireApp(db: Db, slug: string): Promise<AppRow> {
  const row = await db.select().from(apps).where(eq(apps.slug, slug)).get();
  if (!row) throw notFound("app");
  return row;
}

export async function createApp(db: Db, input: CreateApp): Promise<App> {
  const row = await orConflict(db.insert(apps).values(input).returning().get(), "Slug này đã có app khác dùng");
  return toApp(row);
}

export async function updateApp(db: Db, slug: string, input: UpdateApp): Promise<App> {
  const app = await requireApp(db, slug);
  return toApp(await db.update(apps).set({ ...input, updatedAt: new Date() }).where(eq(apps.id, app.id)).returning().get());
}
