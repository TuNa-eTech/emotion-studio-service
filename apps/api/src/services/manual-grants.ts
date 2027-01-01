import {
  GrantReceipt,
  renewalError,
  type GrantHistory,
  type GrantHistoryQuery,
  type GrantTarget,
  type ManualGrant,
  type User,
} from "@app-hub/contracts";
import type { BatchItem } from "drizzle-orm/batch";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { licenses, manualGrants, manualSaleFinance, manualSaleFinanceChanges, user } from "../db/schema/index.ts";
import { AppError, isUniqueViolation, notFound } from "../lib/errors.ts";
import { ensureAccount, manualCreditStatements } from "./credits.ts";
import { guard, stale } from "./ledger.ts";
import { getEntitlement, nextLicenseVersion, noPendingLicense, toLicense, toUser } from "./licenses.ts";
import { publicAccess } from "./studio-access.ts";

const byOwner = (appId: string, userId: string) => and(eq(licenses.appId, appId), eq(licenses.userId, userId));
const pending = and(isNull(manualGrants.receivedAt), isNull(manualGrants.cancelledAt));
const pendingFor = (appId: string, email: string) =>
  and(eq(manualGrants.appId, appId), eq(manualGrants.email, email), pending);
const verifiedOwner = (id: string, email: string) =>
  sql`EXISTS (SELECT 1 FROM user WHERE id=${id} AND email=${email} AND emailVerified=1)`;

/** Tra thẳng tài khoản, kể cả khi không còn trong 200 dòng mới nhất. */
export async function grantTarget(env: Env, db: Db, appId: string, email: string, view: boolean): Promise<GrantTarget> {
  const [owners, waiting] = await db.batch([
    db
      .select()
      .from(user)
      .where(and(eq(user.email, email), eq(user.emailVerified, true))),
    db
      .select({ id: manualGrants.requestKey })
      .from(manualGrants)
      .where(and(pendingFor(appId, email), isNotNull(manualGrants.license)))
      .limit(1),
  ]);
  const owner = owners[0];
  const target = { email, pendingLicense: !!waiting.length };
  if (!owner)
    return {
      ...target,
      user: null,
      license: null,
      access: null,
      entitlement: { active: false, plan: null, expiresAt: null },
    };
  const license = await db.select().from(licenses).where(byOwner(appId, owner.id)).get();
  return {
    ...target,
    user: toUser(owner),
    license: license ? toLicense({ license, user: owner }) : null,
    entitlement: await getEntitlement(db, appId, owner.id),
    access: view ? await publicAccess(env, db, appId, owner.id) : null,
  };
}

type Row = typeof manualGrants.$inferSelect;
function receipt(row: Row): GrantReceipt {
  const {
    requestKey,
    email,
    userId,
    license,
    credits,
    payment,
    note,
    actor,
    createdAt,
    receivedAt,
    cancelledAt,
    cancelledBy,
  } = row;
  return GrantReceipt.parse({
    requestKey,
    email,
    userId,
    license,
    credits,
    payment,
    note,
    actor,
    createdAt: createdAt.toISOString(),
    receivedAt: receivedAt?.toISOString() ?? null,
    cancelledAt: cancelledAt?.toISOString() ?? null,
    cancelledBy,
  });
}

// Chỉ ghép phí lúc lập đơn. Lần đối soát đầu tiên của đơn cũ cũng có thể là phiên bản 1.
async function originalReceipts(db: Db, appId: string, rows: Row[]) {
  const keys = rows.filter((r) => r.payment).map((r) => r.requestKey);
  if (!keys.length) return rows.map(receipt);
  const h = manualSaleFinanceChanges;
  const initial = await db
    .select({ key: h.requestKey, fee: h.feeMinor, rate: h.vndPerUsd })
    .from(h)
    .where(and(eq(h.appId, appId), inArray(h.requestKey, keys), eq(h.revision, 1), eq(h.atIssue, true)));
  const byKey = new Map(initial.map((i) => [i.key, i]));
  return rows.map((row) => {
    const terms = byKey.get(row.requestKey);
    if (!row.payment || terms?.fee == null) return receipt(row);
    const payment = { ...row.payment, feeMinor: terms.fee, ...(terms.rate !== null && { vndPerUsd: terms.rate }) };
    return receipt({ ...row, payment });
  });
}

async function replay(db: Db, appId: string, actor: string, input: ManualGrant) {
  const row = await db.select().from(manualGrants).where(eq(manualGrants.requestKey, input.requestKey)).get();
  if (!row) return null;
  const original = (await originalReceipts(db, appId, [row]))[0]!;
  const submitted = GrantReceipt.parse({ ...original, ...input, actor });
  if (row.appId !== appId || JSON.stringify(original) !== JSON.stringify(submitted))
    throw new AppError("request_key_conflict", "Mã yêu cầu đã dùng cho giao dịch khác.");
  return original;
}

async function delivery(db: Db, row: Row, userId: string) {
  const { appId, license, credits, requestKey, actor, payment } = row;
  const statements: BatchItem<"sqlite">[] = [guard(db, verifiedOwner(userId, row.email))];
  if (license) {
    const { plan, expectedUpdatedAt } = license;
    const expiresAt = license.expiresAt ? new Date(license.expiresAt) : null;
    if (!expectedUpdatedAt) {
      statements.push(db.insert(licenses).values({ appId, userId, plan, expiresAt }));
    } else {
      if (payment) {
        const current = await db.select().from(licenses).where(byOwner(appId, userId)).get();
        if (current) {
          const issue = renewalError(row, {
            plan: current.plan,
            status: current.status,
            updatedAt: current.updatedAt.toISOString(),
            expiresAt: current.expiresAt?.toISOString() ?? null,
          });
          if (issue) throw new AppError("invalid_state", issue);
        }
      }
      statements.push(
        db
          .update(licenses)
          .set({ plan, expiresAt, status: "active", updatedAt: nextLicenseVersion() })
          .where(and(byOwner(appId, userId), eq(licenses.updatedAt, new Date(expectedUpdatedAt)))),
        guard(db, sql`changes() = 1`),
      );
    }
  }
  if (credits) {
    const account = await ensureAccount(db, appId, userId);
    statements.push(
      ...manualCreditStatements(db, {
        accountId: account.id,
        key: "manual:" + requestKey,
        amount: credits,
        actor,
        note: payment ? "Mua ngoài hệ thống" : "Cấp credit",
      }),
    );
  }
  return statements;
}

/** Ghi biên nhận cùng license, lô và sổ. Trước xác minh chỉ giữ lời hứa cấp, không tạo tài khoản. */
export async function issueGrant(db: Db, appId: string, actor: string, input: ManualGrant): Promise<GrantReceipt> {
  const existing = await replay(db, appId, actor, input);
  if (existing) return existing;
  const now = new Date();
  if (input.license?.expiresAt && Date.parse(input.license.expiresAt) <= now.getTime())
    throw new AppError("invalid_state", "Chọn hạn dùng trong tương lai hoặc không thời hạn.");
  const referenceKey = input.payment?.reference.toLowerCase() ?? null;
  const row: Row = {
    ...input,
    appId,
    actor,
    referenceKey,
    createdAt: now,
    recipientId: input.userId,
    receivedAt: input.userId ? now : null,
    cancelledAt: null,
    cancelledBy: null,
  };
  if (
    input.userId &&
    !(await db
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, input.userId), eq(user.email, input.email), eq(user.emailVerified, true)))
      .get())
  )
    throw new AppError("conflict", "Tài khoản đã thay đổi. Hãy tra cứu lại email.");
  const actions = input.userId
    ? await delivery(db, row, input.userId)
    : [guard(db, sql`NOT EXISTS (SELECT 1 FROM user WHERE email=${input.email} AND emailVerified=1)`)];
  const { payment, requestKey } = input;
  // Giữ đúng bốn trường trong JSON để phiên bản API trước vẫn đọc được khi quay lui.
  const legacyPayment = payment && {
    channel: payment.channel,
    reference: payment.reference,
    currency: payment.currency,
    amountMinor: payment.amountMinor,
  };
  // Giữ biên nhận ban đầu bất biến để phát lại sau đối soát không ghi đè số đã chốt.
  const finance =
    payment?.feeMinor === undefined
      ? null
      : {
          requestKey,
          appId,
          actor,
          updatedAt: now,
          revision: 1,
          feeMinor: payment.feeMinor,
          vndPerUsd: payment.vndPerUsd ?? null,
        };
  try {
    await db.batch([
      db.insert(manualGrants).values({ ...row, payment: legacyPayment }),
      ...(finance
        ? [
            db.insert(manualSaleFinance).values(finance),
            db.insert(manualSaleFinanceChanges).values({ ...finance, atIssue: true, reason: "Ghi nhận khi lập đơn" }),
          ]
        : []),
      ...(input.license && input.userId ? [noPendingLicense(db, appId, input.email)] : []),
      ...actions,
    ]);
  } catch (error) {
    if (!isUniqueViolation(error) && !stale(error)) throw error;
    const saved = await replay(db, appId, actor, input);
    if (saved) return saved;
    if (
      referenceKey &&
      (await db
        .select({ id: manualGrants.requestKey })
        .from(manualGrants)
        .where(and(eq(manualGrants.appId, appId), eq(manualGrants.referenceKey, referenceKey)))
        .get())
    )
      throw new AppError("conflict", "Mã đơn đã được ghi nhận cho ứng dụng này. Hãy kiểm tra lịch sử cấp.");
    throw new AppError("conflict", "Tài khoản hoặc license vừa thay đổi hoặc đang chờ nhận. Hãy tra cứu lại.");
  }
  return receipt(row);
}

/** Chỉ chạy từ phiên app. Nếu hai thiết bị mở cùng lúc, đúng một giao dịch thắng cho từng biên nhận. */
export async function claimGrants(db: Db, appId: string, owner: User) {
  const email = owner.email.toLowerCase();
  const rows = await db
    .select()
    .from(manualGrants)
    .where(and(pendingFor(appId, email), verifiedOwner(owner.id, email)))
    .orderBy(asc(sql`manual_grants.rowid`))
    .limit(10);
  for (const row of rows) {
    const actions = await delivery(db, row, owner.id);
    try {
      await db.batch([
        db
          .update(manualGrants)
          .set({ recipientId: owner.id, receivedAt: new Date() })
          .where(and(eq(manualGrants.requestKey, row.requestKey), pending)),
        guard(db, sql`changes() = 1`),
        ...actions,
      ]);
    } catch (error) {
      if (!stale(error) && !isUniqueViolation(error)) throw error;
      // Không ghi đè license phát sinh qua API cũ. Giữ nguyên đơn chờ để nhân sự xử lý.
      const stillWaiting = await db
        .select()
        .from(manualGrants)
        .where(and(eq(manualGrants.requestKey, row.requestKey), pending))
        .get();
      if (!stillWaiting || (row.license && (await db.select().from(licenses).where(byOwner(appId, owner.id)).get())))
        continue;
      throw error;
    }
  }
}

export async function cancelGrant(db: Db, appId: string, key: string, actor: string) {
  const target = and(eq(manualGrants.appId, appId), eq(manualGrants.requestKey, key));
  const row = await db
    .update(manualGrants)
    .set({ cancelledAt: new Date(), cancelledBy: actor })
    .where(and(target, pending))
    .returning()
    .get();
  if (row) return receipt(row);
  const existing = await db.select().from(manualGrants).where(target).get();
  if (!existing) throw notFound("lần cấp");
  if (existing.cancelledAt) return receipt(existing);
  throw new AppError("conflict", "Người dùng đã nhận. Không thể hủy đơn chờ.");
}

export async function grantHistory(db: Db, appId: string, query: GrantHistoryQuery): Promise<GrantHistory> {
  const key = query.search?.toLowerCase();
  const rows = await db
    .select()
    .from(manualGrants)
    .where(
      and(
        eq(manualGrants.appId, appId),
        query.pending ? pending : undefined,
        key ? or(eq(manualGrants.email, key), eq(manualGrants.referenceKey, key)) : undefined,
        query.before
          ? sql`manual_grants.rowid < (SELECT rowid FROM manual_grants
      WHERE appId=${appId} AND requestKey=${query.before})`
          : undefined,
      ),
    )
    .orderBy(desc(sql`manual_grants.rowid`))
    .limit(26);
  const page = rows.slice(0, 25);
  const items = query.includeFinance ? await originalReceipts(db, appId, page) : page.map(receipt);
  return { items, next: rows.length > 25 ? items.at(-1)!.requestKey : null };
}
