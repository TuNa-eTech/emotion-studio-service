import type { StudioScope, StudioSettings, StudioVersion } from "@app-hub/contracts";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { studioVersions } from "../db/schema/index.ts";
import { AppError, notFound, orConflict } from "../lib/errors.ts";

export function defaults(scope: StudioScope): StudioSettings {
  if (scope === "agent")
    return {
      scope,
      value: { enabled: false, audience: { mode: "all" }, dailyMicros: 0, maxOpenTurns: 3, formula: null, models: [] },
    };
  if (scope === "trial")
    return { scope, value: { enabled: false, credits: 400_000, limits: { image: 5, video: 1, audio: 10, chat: 0 } } };
  return {
    scope,
    value: {
      enabled: false,
      creditsPerUsd: 200_000,
      formula: { method: "margin", basisPoints: 2000 },
      providerRefunds: [],
      models: [],
    },
  };
}

const scopeOf = (appId: string, scope: StudioScope) =>
  and(eq(studioVersions.appId, appId), eq(studioVersions.scope, scope));

const toVersion = (row: typeof studioVersions.$inferSelect): StudioVersion => ({
  id: row.id,
  revision: row.revision,
  actor: row.actor,
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
  published: row.published,
  settings: row.settings,
});

export async function history(db: Db, appId: string, scope: StudioScope) {
  const rows = await db
    .select()
    .from(studioVersions)
    .where(scopeOf(appId, scope))
    .orderBy(desc(studioVersions.revision))
    .limit(100);
  return rows.map(toVersion);
}

export async function published(db: Db, appId: string, scope: StudioScope) {
  const row = await db
    .select()
    .from(studioVersions)
    .where(and(scopeOf(appId, scope), eq(studioVersions.published, true)))
    .orderBy(desc(studioVersions.revision))
    .get();
  return row ? toVersion(row) : null;
}

export const currentVersion = (appId: string, scope: StudioScope, id: string | null) => sql`
  (SELECT id FROM studio_versions WHERE appId=${appId} AND scope=${scope} AND published=1 ORDER BY revision DESC LIMIT 1) IS ${id}`;

export async function state(db: Db, appId: string, scope: StudioScope) {
  const row = await db
    .select()
    .from(studioVersions)
    .where(scopeOf(appId, scope))
    .orderBy(desc(studioVersions.revision))
    .get();
  const draft = row && !row.published ? toVersion(row) : null;
  return {
    revision: row?.revision ?? 0,
    settings: row?.settings ?? defaults(scope),
    draft,
    published: await published(db, appId, scope),
  };
}

export async function readVersion(db: Db, appId: string, scope: StudioScope, id: string) {
  const row = await db
    .select()
    .from(studioVersions)
    .where(and(scopeOf(appId, scope), eq(studioVersions.id, id)))
    .get();
  if (!row) throw notFound("phiên bản");
  return toVersion(row);
}

export async function appendVersion(
  db: Db,
  input: {
    appId: string;
    settings: StudioSettings;
    actor: string;
    reason: string;
    revision: number;
    published: boolean;
  },
) {
  const {
    appId,
    settings: { scope },
    revision,
  } = input;
  const current = await state(db, appId, scope);
  const message = "Cấu hình đã thay đổi, hãy tải lại trước khi lưu";
  if (current.revision !== revision) throw new AppError("conflict", message);
  await orConflict(db.insert(studioVersions).values({ ...input, scope, revision: revision + 1 }), message);
  return state(db, appId, scope);
}
