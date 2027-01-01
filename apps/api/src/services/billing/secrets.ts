import type { BillingEnvironment, BillingProvider } from "@app-hub/contracts";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { billingConnections, type SealedSecret } from "../../db/schema/index.ts";
import { masterKey } from "../connections.ts";

/*
 * Khóa của cổng nhập trong CMS. D1 chỉ giữ bản mã; khóa mở là AI_MASTER_KEY nằm ở secret của Worker.
 * Dữ liệu xác thực gồm cổng, môi trường, tài khoản và loại khóa, nên bản mã chép sang dòng khác không mở được.
 */
type Kind = "apiKey" | "webhookSecret";
interface Owner {
  environment: BillingEnvironment;
  provider: BillingProvider;
  accountId: string;
}
const encoder = new TextEncoder();
const context = ({ environment, provider, accountId }: Owner, kind: Kind, id: string) =>
  encoder.encode(JSON.stringify(["billing-1", environment, provider, accountId, kind, id]));

export async function sealSecret(env: Env, owner: Owner, kind: Kind, secret: string): Promise<SealedSecret> {
  const key = await masterKey(env);
  const id = crypto.randomUUID();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: context(owner, kind, id) },
    key,
    encoder.encode(secret),
  );
  return { id, iv: iv.toBase64(), ciphertext: new Uint8Array(bytes).toBase64() };
}

/** null khi chưa có khóa hoặc không mở được. Người gọi coi như cổng chưa dùng được, không đoán. */
async function openSecret(env: Env, owner: Owner, kind: Kind, sealed: SealedSecret | null): Promise<string | null> {
  if (!sealed) return null;
  try {
    const bytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Uint8Array.fromBase64(sealed.iv), additionalData: context(owner, kind, sealed.id) },
      await masterKey(env),
      Uint8Array.fromBase64(sealed.ciphertext),
    );
    return new TextDecoder().decode(bytes);
  } catch {
    console.error({ message: "billing secret unreadable", provider: owner.provider, kind });
    return null;
  }
}

export const findConnection = (db: Db, environment: BillingEnvironment, provider: BillingProvider) =>
  db
    .select()
    .from(billingConnections)
    .where(and(eq(billingConnections.environment, environment), eq(billingConnections.provider, provider)))
    .get();

export async function readConnection(env: Env, db: Db, environment: BillingEnvironment, provider: BillingProvider) {
  const row = await findConnection(db, environment, provider);
  if (!row) return null;
  const [apiKey, webhookSecret] = await Promise.all([
    openSecret(env, row, "apiKey", row.apiKey),
    openSecret(env, row, "webhookSecret", row.webhookSecret),
  ]);
  return { environment, organizationId: row.accountId, apiKey, webhookSecret };
}
