import { applyD1Migrations } from "cloudflare:test";
import { env, withEnv } from "cloudflare:workers";
import type { D1Migration } from "@cloudflare/vitest-plugin";
import { eq } from "drizzle-orm";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { afterEach, expect, it, vi } from "vitest";
import { createDb } from "../src/db/client.ts";
import { createdAt, id, updatedAt } from "../src/db/schema/columns.ts";
import { apps, creditEntries, creditLots, licenses, user } from "../src/db/schema/index.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { inspectWallets } from "../src/services/wallet-audit.ts";
import { api, buy, db, deliver, mockPolar, offersOf, openWorkerShop, replay } from "./billing-helpers.ts";
import { proOrder } from "./fixtures/polar-events.ts";
import { admin, publicFetch, signIn } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Cố định các cột ở 0001 để phát hiện thay đổi làm hỏng truy vấn cũ.
const accounts = sqliteTable("credit_accounts", {
  id: id(),
  appId: text(),
  userId: text(),
  balance: integer(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
const entries = sqliteTable("credit_entries", {
  id: id(),
  accountId: text(),
  key: text(),
  kind: text(),
  amount: integer(),
  jobId: text(),
  createdBy: text(),
  createdAt: createdAt(),
});

it("phiên 0001 đọc được sau nâng cấp, số dư không rõ nguồn vẫn hiện nhưng không tiêu được", async () => {
  const { LEGACY_DB, TEST_MIGRATIONS } = env as Env & {
    LEGACY_DB: D1Database;
    TEST_MIGRATIONS: D1Migration[];
  };
  const migrate = (n: number) => applyD1Migrations(LEGACY_DB, TEST_MIGRATIONS.slice(0, n));
  await migrate(2);
  const old = createDb(LEGACY_DB);
  const appId = crypto.randomUUID(),
    accountId = crypto.randomUUID();
  const slug = "emotion-studio";
  const email = "legacy@example.test";
  await withEnv({ ...env, DB: LEGACY_DB }, async () => {
    const token = await signIn(email);
    const owner = await old.select().from(user).where(eq(user.email, email)).get();
    if (!owner) throw new Error("Thiếu tài khoản thử");
    const userId = owner.id;
    await old.batch([
      old.insert(apps).values({ id: appId, slug, name: slug, tagline: "" }),
      old.insert(licenses).values({ appId, userId, plan: "pro" }),
      old.insert(accounts).values({ id: accountId, appId, userId, balance: 73 }),
      old.insert(entries).values({
        accountId,
        key: "grant:" + crypto.randomUUID(),
        kind: "grant",
        amount: 73,
      }),
    ]);
    const snapshot = () => old.batch([old.select().from(accounts), old.select().from(entries)]);
    const before = await snapshot();
    const read = async (path: string) => {
      const res = await publicFetch("/v1/me" + path, {
        headers: { Authorization: "Bearer " + token },
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(TEST_MIGRATIONS.length).toBeGreaterThanOrEqual(6);
    for (let n = 2; n <= TEST_MIGRATIONS.length; n++) {
      await migrate(n);
      expect(await snapshot()).toEqual(before);
      expect(await read("")).toMatchObject({ id: userId });
    }
    const root = "/apps/" + slug;
    const apply = { actor: "review@example.test", reason: "Diễn tập nâng cấp" };
    for (let i = 0; i < 2; i++) {
      const report = await inspectWallets(createDb(LEGACY_DB), appId, {}, apply);
      expect(report).toMatchObject({
        balance: 73,
        ledger: 73,
        migrated: 0,
        exceptions: [{ accountId, issues: expect.arrayContaining(["unknown_source"]) }],
      });
      expect(await read(root + "/entitlement")).toEqual({
        active: true,
        plan: "pro",
        expiresAt: null,
      });
      expect(await read(root + "/credits")).toEqual({ balance: 73 });
      expect(await read(root + "/ai/access")).toMatchObject({
        enabled: false,
        availableCredits: 0,
        lockedCredits: 73,
      });
      expect(await old.select().from(creditLots)).toEqual([]);
      expect(await snapshot()).toEqual(before);
    }
  });
});

it("đóng bán chặn phiên mới nhưng đơn cũ gửi webhook muộn và phát lại chỉ cấp một lần", async () => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Date.parse("2026-12-26T08:05:10Z"),
  });
  const shop = await openWorkerShop();
  const paid = replay(shop, await buy(shop, "pro"))(proOrder[1]);
  const polar = mockPolar();
  await admin("PUT", "/apps/" + shop.slug + "/billing/sales", {
    enabled: false,
    reason: "Diễn tập đóng bán",
  });
  expect(await offersOf(shop)).toMatchObject({ enabled: false });
  await api(shop, "POST", "/checkouts", { requestKey: crypto.randomUUID(), kind: "pro" }, 503);
  vi.setSystemTime(new Date("2026-12-26T08:12:00Z"));
  const key = "msg_" + crypto.randomUUID();
  await deliver(paid, key);
  await deliver(paid, key);
  await deliver(paid);
  expect(polar.calls).toHaveLength(0);
  const wallet = await readWallet(db, shop.appId, shop.user.id);
  expect(wallet.verified).toBe(true);
  expect(wallet.access).toMatchObject({
    plan: "pro",
    availableCredits: 2_800_000,
  });
  expect(await db.select().from(creditEntries).where(eq(creditEntries.accountId, wallet.account.id))).toHaveLength(1);
  expect(await db.select().from(creditLots).where(eq(creditLots.accountId, wallet.account.id))).toHaveLength(1);
  expect(await offersOf(shop)).toMatchObject({ enabled: false });
});
