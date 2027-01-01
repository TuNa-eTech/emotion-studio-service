import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import { createdAt, id, updatedAt } from "../src/db/schema/columns.ts";
import {
  apps,
  billingOrders,
  billingSettings,
  creditEntries,
  creditLots,
  licenses,
  mediaSafety,
  providerCalls,
  user,
} from "../src/db/schema/index.ts";
import { resolveJob } from "../src/services/ai-jobs.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { inspectWallets } from "../src/services/wallet-audit.ts";

// Định nghĩa đầu vào ở mốc 0001 để chạy thật migration mới với dữ liệu đã ẩn danh.
const wallets = sqliteTable("credit_accounts", {
  id: id(),
  appId: text(),
  userId: text(),
  balance: integer(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
const ledger = sqliteTable("credit_entries", {
  id: id(),
  accountId: text(),
  key: text(),
  kind: text(),
  amount: integer(),
  jobId: text(),
  createdBy: text(),
  createdAt: createdAt(),
});
const jobs = sqliteTable("ai_jobs", {
  id: id(),
  accountId: text(),
  requestKey: text(),
  request: text({ mode: "json" }),
  status: text(),
  provider: text(),
  heldCredits: integer(),
  creditsPer1000: integer(),
  createdAt: createdAt(),
});

it("kiểm kê chỉ đọc, liên kết theo trang, chạy lại sau gián đoạn, giữ quyền và job cũ", async () => {
  const { LEGACY_DB, TEST_MIGRATIONS } = env as Env & { LEGACY_DB: D1Database; TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS.slice(0, 2));
  let db = createDb(LEGACY_DB);
  const appId = crypto.randomUUID(),
    slug = "legacy";
  const actor = "operator@example.com",
    reason = "Đối chiếu";
  const makeId = (n: number) => "00000000-0000-4000-8000-00000000000" + n;
  const jobId = crypto.randomUUID();
  await db.insert(apps).values({ id: appId, slug, name: slug, tagline: "" });
  for (const i of [1, 2, 3, 4]) {
    const accountId = makeId(i),
      userId = "owner-" + i;
    await db.batch([
      db.insert(user).values({ id: userId, email: userId + "@example.com", name: "Thử" }),
      db.insert(licenses).values({ appId, userId, plan: "pro" }),
      db.insert(wallets).values({ id: accountId, appId, userId, balance: i === 1 ? 80 : i === 3 ? 90 : 100 }),
      db.insert(ledger).values({
        accountId,
        kind: "grant",
        amount: 100,
        key: "grant:" + crypto.randomUUID(),
        createdBy: i === 4 ? null : actor,
      }),
    ]);
  }
  await db.batch([
    db.insert(jobs).values({
      id: jobId,
      accountId: makeId(1),
      requestKey: crypto.randomUUID(),
      creditsPer1000: 1000,
      heldCredits: 20,
      status: "needs_review",
      provider: "simulated",
      request: { capability: "speech.generate.v1", input: { voice: "test", text: "Thử" } },
    }),
    db.insert(ledger).values({ accountId: makeId(1), jobId, amount: -20, kind: "hold", key: "hold:" + jobId }),
  ]);
  await applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS.slice(0, 3));
  db = createDb(LEGACY_DB);
  const before = await inspectWallets(db, appId, {});
  expect(before).toMatchObject({
    accounts: 4,
    balance: 370,
    ledger: 380,
    held: 20,
    entries: 5,
    eligible: 2,
    migrated: 0,
    licenses: { pro: 4, active: 4 },
  });
  expect(before.exceptions.map((v) => v.accountId)).toEqual([makeId(3), makeId(4)]);
  expect(await db.select().from(creditLots)).toHaveLength(0);
  expect((await readWallet(db, appId, "owner-1")).verified).toBe(false);
  const page = await inspectWallets(db, appId, { limit: 1 }, { actor, reason });
  expect(page).toMatchObject({ migrated: 1, next: makeId(1) });
  expect((await inspectWallets(db, appId, { limit: 1 }, { actor, reason })).migrated).toBe(0);
  expect((await inspectWallets(db, appId, { after: page.next! }, { actor, reason })).migrated).toBe(1);
  expect(await db.select().from(creditEntries)).toHaveLength(5);
  expect(await db.select().from(creditLots)).toHaveLength(2);
  expect(await inspectWallets(db, appId, {}, { actor, reason })).toMatchObject({ ...before, eligible: 0, migrated: 0 });
  expect((await readWallet(db, appId, "owner-1")).access).toMatchObject({
    plan: "pro",
    availableCredits: 80,
    heldCredits: 20,
    periodEnd: null,
  });
  // 0003 chỉ thêm dữ liệu Polar, không viết lại ví, license hay công việc đang giữ tiền.
  const totals = await inspectWallets(db, appId, {});
  const lots = await db.select().from(creditLots);
  await applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS.slice(0, 4));
  db = createDb(LEGACY_DB);
  expect(await inspectWallets(db, appId, {})).toEqual(totals);
  expect(await db.select().from(creditLots)).toEqual(lots);
  expect(await db.select().from(billingOrders)).toHaveLength(0);
  expect((await LEGACY_DB.prepare("SELECT * FROM billing_settings").all()).results).toHaveLength(0);
  // Kiểm tra nâng tiếp 0004 trên bản đã có cấu hình Polar và quét lại không đổi dữ liệu.
  // Ghi bằng SQL như bản API cũ, vì lúc này chưa có các cột thêm về sau.
  await LEGACY_DB.prepare("INSERT INTO billing_settings (appId, environment, salesEnabled, updatedBy, updatedAt) VALUES (?, 'sandbox', 1, ?, 0)")
    .bind(appId, actor)
    .run();
  await applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS);
  await applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS);
  db = createDb(LEGACY_DB);
  // App đã bán từ trước khi có nhiều cổng thì vẫn bán bằng Polar.
  expect(await db.select().from(billingSettings)).toEqual([
    { appId, environment: "sandbox", salesEnabled: true, activeProvider: "polar", updatedBy: actor, updatedAt: new Date(0) },
  ]);
  expect(await db.select().from(providerCalls)).toHaveLength(0);
  expect(await db.select().from(mediaSafety)).toHaveLength(0);
  expect(await inspectWallets(db, appId, {})).toEqual(totals);
  expect(await db.select().from(creditLots)).toEqual(lots);
  await resolveJob(env, db, { app: { id: appId, slug }, jobId, resolvedBy: actor, outcome: "refund" });
  expect((await readWallet(db, appId, "owner-1")).access.availableCredits).toBe(100);
  expect((await readWallet(db, appId, "owner-3")).access.availableCredits).toBe(0);
  expect(
    await db
      .select()
      .from(creditEntries)
      .where(eq(creditEntries.accountId, makeId(3))),
  ).toHaveLength(1);
});
