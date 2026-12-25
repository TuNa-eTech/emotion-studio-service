import { z } from "zod";
import { Id, PublishStatus, Slug, Timestamp } from "./common.ts";
import { StoredFile } from "./files.ts";

export const TemplateVariant = z
  .object({ slug: Slug, name: z.string(), file: StoredFile })
  .meta({ id: "TemplateVariant" });
export type TemplateVariant = z.infer<typeof TemplateVariant>;

export const Template = z
  .object({
    id: Id,
    slug: Slug,
    name: z.string(),
    description: z.string(),
    category: z.string(),
    status: PublishStatus,
    preview: StoredFile.nullable(),
    variants: z.array(TemplateVariant),
    updatedAt: Timestamp,
  })
  .meta({ id: "Template" });
export type Template = z.infer<typeof Template>;

export const CreateTemplate = z
  .object({
    slug: Slug,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    category: z.string().trim().min(1).max(40),
  })
  .meta({ id: "CreateTemplate" });
export type CreateTemplate = z.infer<typeof CreateTemplate>;

export const UpdateTemplate = CreateTemplate.omit({ slug: true })
  .extend({ status: PublishStatus, previewFileId: Id.nullable() })
  .partial()
  .meta({ id: "UpdateTemplate" });
export type UpdateTemplate = z.infer<typeof UpdateTemplate>;

export const SetTemplateVariant = z
  .object({ name: z.string().trim().min(1).max(40), fileId: Id })
  .meta({ id: "SetTemplateVariant" });
export type SetTemplateVariant = z.infer<typeof SetTemplateVariant>;
