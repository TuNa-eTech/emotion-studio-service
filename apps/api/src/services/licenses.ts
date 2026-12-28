import type { CreateLicense, Entitlement, License, UpdateLicense, User } from "@app-hub/contracts";
import { and, desc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { creditAccounts, creditLots, licenses, studioAudit, user } from "../db/schema/index.ts";
import { AppError, notFound, orConflict } from "../lib/errors.ts";
import { guard, stale } from "./ledger.ts";

export const toUser = (row: typeof user.$inferSelect): User => ({
  id: row.id,
  email: row.email,
  name: row.name,
  createdAt: row.createdAt.toISOString(),
});

type Joined = { license: typeof licenses.$inferSelect; user: typeof user.$inferSelect };

export const toLicense = ({ license, user }: Joined): License => ({
  id: license.id,
  plan: license.plan,
  status: license.status,
  expiresAt: license.expiresAt?.toISOString() ?? null,
  createdAt: license.createdAt.toISOString(),
  updatedAt: license.updatedAt.toISOString(),
  user: toUser(user),
});

const toDate = (value: string | null) => (value === null ? null : new Date(value));

export async function listUsers(db: Db): Promise<User[]> {
  return (await db.select().from(user).orderBy(desc(user.createdAt)).limit(200)).map(toUser);
}

export async function listLicenses(db: Db, appId: string): Promise<License[]> {
  const rows = await db
    .select({ license: licenses, user })
    .from(licenses)
    .innerJoin(user, eq(user.id, licenses.userId))
    .where(eq(licenses.appId, appId))
    .orderBy(desc(licenses.updatedAt))
    .limit(200);
  return rows.map(toLicense);
}

async function getLicense(db: Db, appId: string, id: string): Promise<License> {
  const row = await db
    .select({ license: licenses, user })
    .from(licenses)
    .innerJoin(user, eq(user.id, licenses.userId))
    .where(and(eq(licenses.id, id), eq(licenses.appId, appId)))
    .get();
  if (!row) throw notFound("license");
  return toLicense(row);
}

export async function requireUserByEmail(db: Db, email: string): Promise<typeof user.$inferSelect> {
  const row = await db.select().from(user).where(eq(user.email, email.trim().toLowerCase())).get();
  if (!row?.emailVerified)
    throw new AppError(
      "not_found",
      "Chưa có tài khoản đã xác minh email này. Có thể cấp trước trong mục License và credit.",
    );
  return row;
}

/** Cả hai đường cấp trực tiếp phải tôn trọng license chờ từ trước khi xác minh. */
export const noPendingLicense = (db: Db, appId: string, email: string) =>
  guard(
    db,
    sql`NOT EXISTS (SELECT 1 FROM manual_grants WHERE appId=${appId} AND email=${email}
    AND license IS NOT NULL AND receivedAt IS NULL AND cancelledAt IS NULL)`,
  );

export async function createLicense(db: Db, appId: string, input: CreateLicense): Promise<License> {
  const owner = await requireUserByEmail(db, input.email);
  const id = crypto.randomUUID();
  try {
    await orConflict(
      db.batch([
        noPendingLicense(db, appId, owner.email),
        db
          .insert(licenses)
          .values({ id, appId, userId: owner.id, plan: input.plan, expiresAt: toDate(input.expiresAt) }),
      ]),
      "Người này đã có license cho app này",
    );
  } catch (error) {
    if (!stale(error)) throw error;
    throw new AppError("conflict", "Đã có license chờ nhận cho email này.");
  }
  return getLicense(db, appId, id);
}

export const nextLicenseVersion = () => sql`max(updatedAt + 1, ${Date.now()})`;

export async function updateLicense(
  db: Db,
  appId: string,
  id: string,
  input: UpdateLicense,
  actor: string,
): Promise<License> {
  const current = await getLicense(db, appId, id);
  const { expiresAt, expectedUpdatedAt, ...rest } = input;
  const expected = new Date(expectedUpdatedAt ?? current.updatedAt);
  try {
    await db.batch([
      db
        .update(licenses)
        .set({
          ...rest,
          ...(expiresAt !== undefined && { expiresAt: toDate(expiresAt) }),
          updatedAt: nextLicenseVersion(),
        })
        .where(and(eq(licenses.appId, appId), eq(licenses.id, id), eq(licenses.updatedAt, expected))),
      guard(db, sql`changes() = 1`),
      db.insert(studioAudit).values({
        appId,
        actor,
        subject: id,
        action: input.status === "revoked" ? "license.revoke" : "license.update",
        reason: "Thay đổi license trong CMS",
      }),
    ]);
  } catch (error) {
    if (!stale(error)) throw error;
    throw new AppError("conflict", "License vừa thay đổi. Hãy tải lại trước khi sửa.");
  }
  return getLicense(db, appId, id);
}

export async function getEntitlement(db: Db, appId: string, userId: string, now = new Date()): Promise<Entitlement> {
  const row = await db
    .select()
    .from(licenses)
    .where(and(eq(licenses.appId, appId), eq(licenses.userId, userId)))
    .get();
  const paid = await db
    .select({ end: creditLots.expiresAt, revoked: creditLots.revokedAt })
    .from(creditLots)
    .innerJoin(creditAccounts, eq(creditAccounts.id, creditLots.accountId))
    .where(
      and(
        eq(creditAccounts.appId, appId),
        eq(creditAccounts.userId, userId),
        eq(creditLots.source, "pro"),
        lte(creditLots.startsAt, now),
        gt(creditLots.expiresAt, now),
        or(isNull(creditLots.revokedAt), gt(creditLots.revokedAt, now)),
      ),
    );
  const paidEnd = paid.reduce(
    (end, p) => Math.max(end, Math.min(p.end!.getTime(), p.revoked?.getTime() ?? Infinity)),
    0,
  );
  if (
    paidEnd &&
    !(row?.plan === "pro" && row.status === "active" && (!row.expiresAt || row.expiresAt.getTime() > paidEnd))
  ) {
    return { active: true, plan: "pro", expiresAt: new Date(paidEnd).toISOString() };
  }
  if (!row) return { active: false, plan: null, expiresAt: null };
  return {
    active: row.status === "active" && (row.expiresAt === null || row.expiresAt > now),
    plan: row.plan,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}
