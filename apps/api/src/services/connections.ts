import {
  type ChangeConnection,
  type Connection,
  type ConnectionCheck,
  type NewConnection,
  providerInfo,
  providerUrl,
  type StudioProvider,
} from "@app-hub/contracts";
import { and, desc, eq, sql } from "drizzle-orm";
import { listModels } from "../ai/model-list.ts";
import type { Db } from "../db/client.ts";
import { providerAccounts, secretVersions, studioAudit } from "../db/schema/index.ts";
import { AppError, notFound, orConflict } from "../lib/errors.ts";
import { guard, stale } from "./ledger.ts";
import { paused } from "./media-port.ts";

type Account = typeof providerAccounts.$inferSelect;
type Sealed = Pick<Account, "provider" | "environment" | "appId" | "id" | "baseUrl">;
const encoder = new TextEncoder();
export const local = (env: Env) => env.ENVIRONMENT === "development" || env.ENVIRONMENT === "test";

export async function masterKey(env: Env) {
  try {
    const bytes = Uint8Array.fromBase64(env.AI_MASTER_KEY ?? "");
    if (bytes.byteLength !== 32) throw paused();
    return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  } catch {
    throw paused();
  }
}

// Địa chỉ tự nhập là một phần của dữ liệu xác thực: đổi địa chỉ trong D1 cũng không gửi được khóa đi nơi khác.
const context = (a: Sealed, version: string) =>
  encoder.encode(
    JSON.stringify(["studio-1", a.environment, a.appId, a.provider, a.id, version, ...(a.baseUrl ? [a.baseUrl] : [])]),
  );

async function seal(env: Env, account: Sealed, secret: string) {
  const key = await masterKey(env);
  const id = crypto.randomUUID();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = encoder.encode(secret);
  const bytes = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: context(account, id) }, key, clear);
  return { id, providerAccountId: account.id, iv: iv.toBase64(), ciphertext: new Uint8Array(bytes).toBase64() };
}

export async function connections(env: Env, db: Db, appId: string) {
  return db
    .select()
    .from(providerAccounts)
    .where(and(eq(providerAccounts.appId, appId), eq(providerAccounts.environment, env.ENVIRONMENT)))
    .orderBy(desc(providerAccounts.changedAt));
}

function publicFields(row: Account): Connection {
  const { id, provider, label, environment, enabled, revision, fingerprint, changedAt } = row;
  return {
    id,
    provider,
    label,
    baseUrl: row.baseUrl ?? providerInfo[provider].baseUrl,
    environment,
    enabled,
    revision,
    fingerprint,
    changedAt: changedAt.toISOString(),
    verification: provider === "simulated" ? "simulated" : "unverified",
  };
}

export async function listConnections(env: Env, db: Db, appId: string) {
  return (await connections(env, db, appId)).map(publicFields);
}

export async function requireConnection(env: Env, db: Db, appId: string, id: string) {
  const account = await db
    .select()
    .from(providerAccounts)
    .where(
      and(
        eq(providerAccounts.id, id),
        eq(providerAccounts.appId, appId),
        eq(providerAccounts.environment, env.ENVIRONMENT),
      ),
    )
    .get();
  if (!account) throw notFound("kết nối");
  return account;
}

function checkSecret(provider: StudioProvider, input: { secret?: string; reason: string; label?: string; baseUrl?: string }) {
  if (
    input.secret &&
    (provider === "simulated" || [input.reason, input.label, input.baseUrl].some((text) => text?.includes(input.secret!)))
  ) {
    throw new AppError("invalid_state", "Kiểm tra khóa và nội dung công khai");
  }
}

export async function newConnection(env: Env, db: Db, appId: string, actor: string, input: NewConnection) {
  const { provider, label, secret, reason } = input;
  const baseUrl = provider === "custom" ? providerUrl(input.baseUrl ?? "") : null;
  if (provider === "custom" && !baseUrl) throw new AppError("invalid_state", "Kiểm tra lại URL của kết nối");
  if (provider === "simulated" ? !local(env) : !secret) throw new AppError("invalid_state", "Kết nối thiếu cấu hình");
  checkSecret(provider, input);
  const id = crypto.randomUUID();
  const row = { id, appId, provider, baseUrl, environment: env.ENVIRONMENT };
  const sealed = secret ? await seal(env, row, secret) : null;
  await orConflict(
    db.batch([
      db
        .insert(providerAccounts)
        .values({
          ...row,
          label,
          enabled: true,
          revision: 1,
          secretVersion: sealed?.id,
          fingerprint: sealed ? "••••" + sealed.id.slice(-6) : null,
        }),
      ...(sealed ? [db.insert(secretVersions).values(sealed)] : []),
      db.insert(studioAudit).values({ appId, actor, reason, subject: id, action: "connection.create" }),
    ]),
    "Tên kết nối đã tồn tại",
  );
  return publicFields(await requireConnection(env, db, appId, id));
}

export async function changeConnection(
  env: Env,
  db: Db,
  appId: string,
  id: string,
  actor: string,
  input: ChangeConnection,
) {
  const row = await requireConnection(env, db, appId, id);
  if (input.revision !== row.revision) throw new AppError("conflict", "Kết nối đã thay đổi");
  checkSecret(row.provider, input);
  const sealed = input.secret ? await seal(env, row, input.secret) : null;
  const action = sealed
    ? "connection.rotate"
    : input.enabled === undefined
      ? "connection.rename"
      : input.enabled
        ? "connection.enable"
        : "connection.disable";
  try {
    const change = db.batch([
      guard(
        db,
        sql`EXISTS (SELECT 1 FROM provider_accounts WHERE id=${id} AND appId=${appId} AND revision=${input.revision})`,
      ),
      ...(sealed ? [db.insert(secretVersions).values(sealed)] : []),
      db
        .update(providerAccounts)
        .set({
          revision: row.revision + 1,
          label: input.label ?? row.label,
          enabled: input.enabled ?? row.enabled,
          changedAt: new Date(),
          ...(sealed && { secretVersion: sealed.id, fingerprint: "••••" + sealed.id.slice(-6) }),
        })
        .where(eq(providerAccounts.id, id)),
      db
        .insert(studioAudit)
        .values({
          appId,
          actor,
          reason: input.reason,
          subject: id,
          action,
        }),
    ]);
    await orConflict(change, "Tên kết nối đã tồn tại");
  } catch (e) {
    if (stale(e)) throw new AppError("conflict", "Kết nối đã thay đổi");
    throw e;
  }
  return publicFields(await requireConnection(env, db, appId, id));
}

/** Kiểm tra giải mã tại chỗ. Không thử tạo nội dung khi chưa có phép kiểm tra miễn phí. */
export async function testConnection(env: Env, db: Db, appId: string, id: string) {
  const row = await requireConnection(env, db, appId, id);
  await loadCredential(env, db, { appId, providerAccountId: id, provider: row.provider });
  return publicFields(row);
}

/** Hỏi danh sách model bằng một lệnh đọc, không tạo nội dung và không phát sinh phí. */
export async function checkConnection(env: Env, db: Db, appId: string, id: string): Promise<ConnectionCheck> {
  const row = await requireConnection(env, db, appId, id);
  const apiKey = await loadCredential(env, db, { appId, providerAccountId: id, provider: row.provider });
  const baseUrl = row.baseUrl ?? providerInfo[row.provider].baseUrl;
  if (!baseUrl || row.provider === "runway") return { status: "unlisted", httpStatus: null, models: [] };
  return listModels(baseUrl, apiKey);
}

export async function loadCredential(
  env: Env,
  db: Db,
  input: {
    appId: string;
    providerAccountId: string;
    provider: string;
    credentialVersion?: string | null;
  },
) {
  const row = await requireConnection(env, db, input.appId, input.providerAccountId);
  if (!row.enabled || row.provider !== input.provider) throw paused();
  if (row.provider === "simulated" && local(env)) return "";
  if (!row.secretVersion) throw paused();
  // Phiên bản cũ dùng để xác minh cùng tài khoản. Sau khi luân chuyển luôn dùng khóa hiện hành.
  if (input.credentialVersion && input.credentialVersion !== row.secretVersion) {
    const previous = await db
      .select({ owner: secretVersions.providerAccountId })
      .from(secretVersions)
      .where(eq(secretVersions.id, input.credentialVersion))
      .get();
    if (previous?.owner !== row.id) throw paused();
  }
  const v = await db
    .select()
    .from(secretVersions)
    .where(and(eq(secretVersions.id, row.secretVersion), eq(secretVersions.providerAccountId, row.id)))
    .get();
  if (!v) throw paused();
  try {
    const clear = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Uint8Array.fromBase64(v.iv), additionalData: context(row, v.id) },
      await masterKey(env),
      Uint8Array.fromBase64(v.ciphertext),
    );
    return new TextDecoder().decode(clear);
  } catch {
    throw paused();
  }
}

export async function auditHistory(db: Db, appId: string) {
  const rows = await db
    .select()
    .from(studioAudit)
    .where(eq(studioAudit.appId, appId))
    .orderBy(desc(studioAudit.createdAt))
    .limit(200);
  return rows.map(({ id, actor, action, subject, reason, createdAt }) => ({
    id,
    actor,
    action,
    subject,
    reason,
    createdAt: createdAt.toISOString(),
  }));
}
