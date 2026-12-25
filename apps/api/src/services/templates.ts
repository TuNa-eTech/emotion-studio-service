import type { CreateTemplate, SetTemplateVariant, Template, UpdateTemplate } from "@app-hub/contracts";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { templates, templateVariants } from "../db/schema/index.ts";
import { AppError, notFound, orConflict } from "../lib/errors.ts";
import { loadStoredFiles, requireReadyFile } from "./files.ts";

type TemplateRow = typeof templates.$inferSelect;

async function withFiles(db: Db, rows: TemplateRow[], apiOrigin: string): Promise<Template[]> {
  if (rows.length === 0) return [];
  const variants = await db
    .select()
    .from(templateVariants)
    .where(
      inArray(
        templateVariants.templateId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(templateVariants.name);
  const stored = await loadStoredFiles(
    db,
    [...variants.map((variant) => variant.fileId), ...rows.flatMap((row) => row.previewFileId ?? [])],
    apiOrigin,
  );
  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    category: row.category,
    status: row.status,
    preview: (row.previewFileId && stored.get(row.previewFileId)) || null,
    updatedAt: row.updatedAt.toISOString(),
    variants: variants.flatMap((variant) => {
      const file = stored.get(variant.fileId);
      return variant.templateId === row.id && file ? [{ slug: variant.slug, name: variant.name, file }] : [];
    }),
  }));
}

async function find(db: Db, where: SQL | undefined, apiOrigin: string): Promise<Template[]> {
  return withFiles(db, await db.select().from(templates).where(where).orderBy(templates.name), apiOrigin);
}

export const listTemplates = (db: Db, appId: string, apiOrigin: string) =>
  find(db, eq(templates.appId, appId), apiOrigin);

export const listPublishedTemplates = (db: Db, appId: string, apiOrigin: string) =>
  find(db, and(eq(templates.appId, appId), eq(templates.status, "published")), apiOrigin);

export async function getTemplate(db: Db, appId: string, id: string, apiOrigin: string): Promise<Template> {
  const [template] = await find(db, and(eq(templates.id, id), eq(templates.appId, appId)), apiOrigin);
  if (!template) throw notFound("mẫu");
  return template;
}

export async function createTemplate(db: Db, appId: string, input: CreateTemplate, apiOrigin: string) {
  const row = await orConflict(
    db
      .insert(templates)
      .values({ ...input, appId })
      .returning()
      .get(),
    "Slug này đã có mẫu khác dùng",
  );
  return getTemplate(db, appId, row.id, apiOrigin);
}

export async function updateTemplate(db: Db, appId: string, id: string, input: UpdateTemplate, apiOrigin: string) {
  const current = await getTemplate(db, appId, id, apiOrigin);
  if (input.status === "published" && current.variants.length === 0) {
    throw new AppError("invalid_state", "Mẫu cần ít nhất một biến thể trước khi công bố");
  }
  if (input.previewFileId) await requireReadyFile(db, appId, input.previewFileId);
  await db
    .update(templates)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(templates.id, id));
  return getTemplate(db, appId, id, apiOrigin);
}

export async function deleteTemplate(db: Db, appId: string, id: string, apiOrigin: string): Promise<void> {
  await getTemplate(db, appId, id, apiOrigin);
  await db.delete(templates).where(eq(templates.id, id));
}

export async function setTemplateVariant(
  db: Db,
  appId: string,
  id: string,
  slug: string,
  input: SetTemplateVariant,
  apiOrigin: string,
) {
  await getTemplate(db, appId, id, apiOrigin);
  await requireReadyFile(db, appId, input.fileId);
  await db.batch([
    db
      .insert(templateVariants)
      .values({ templateId: id, slug, ...input })
      .onConflictDoUpdate({ target: [templateVariants.templateId, templateVariants.slug], set: input }),
    db.update(templates).set({ updatedAt: new Date() }).where(eq(templates.id, id)),
  ]);
  return getTemplate(db, appId, id, apiOrigin);
}
