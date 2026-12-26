import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import { creditEntries } from "../src/db/schema/index.ts";
import { requireApp } from "../src/services/apps.ts";
import { ensureAccount } from "../src/services/credits.ts";
import { createLicense, getEntitlement, requireUserByEmail } from "../src/services/licenses.ts";
import {
  freezePaidLotStatements,
  getPaidLot,
  paidGrantStatements,
  paidReversalStatements,
  revokePaidPeriodStatements,
} from "../src/services/paid-credits.ts";
import { readWallet } from "../src/services/studio-access.ts";
import { createTestApp, signIn } from "./helpers.ts";

const db = createDb(env.DB);
let appId: string, userId: string, accountId: string, email: string;
const subscriptionKey = crypto.randomUUID();
const grant = (amount: number, start?: number, end?: number, orderKey: string = crypto.randomUUID()) => ({
  accountId,
  amount,
  orderKey,
  valueCents: 999,
  offerVersion: "v1",
  kind: start ? ("pro" as const) : ("topup" as const),
  period: start && end ? { subscriptionKey, startsAt: new Date(start), endsAt: new Date(end) } : undefined,
});
beforeEach(async () => {
  appId = (await requireApp(db, await createTestApp())).id;
  email = crypto.randomUUID() + "@example.com";
  await signIn(email);
  userId = (await requireUserByEmail(db, email)).id;
  accountId = (await ensureAccount(db, appId, userId)).id;
});

it("gia hạn sớm chỉ mở đúng kỳ và bảo lưu tiền nạp", async () => {
  const now = Date.UTC(2026, 11, 26, 12);
  const one = grant(2_200_000, now - 1_000, now + 60_000);
  const two = grant(2_800_000, now + 60_000, now + 120_000);
  await db.batch([
    ...paidGrantStatements(db, one, new Date(now)),
    ...paidGrantStatements(db, grant(500_000), new Date(now + 1)),
    ...paidGrantStatements(db, two, new Date(now + 2)),
  ]);
  await expect(db.batch(paidGrantStatements(db, one, new Date(now)))).rejects.toThrow();
  await expect(
    db.batch(paidGrantStatements(db, { ...one, orderKey: crypto.randomUUID() }, new Date(now))),
  ).rejects.toThrow();
  const read = async (delta: number) => (await readWallet(db, appId, userId, new Date(now + delta))).access;
  // Đọc ở mốc trước khi nạp 1 ms tái hiện sai lệch của bài kiểm thử cũ.
  expect(await read(0)).toMatchObject({ availableCredits: 2_200_000, plan: "pro" });
  expect(await read(2)).toMatchObject({ availableCredits: 2_700_000, plan: "pro" });
  expect(await read(59_999)).toMatchObject({ periodCredits: 2_200_000, topUpCredits: 500_000 });
  for (let i = 0; i < 2; i++)
    expect(await read(60_000)).toMatchObject({
      periodCredits: 2_800_000,
      topUpCredits: 500_000,
      availableCredits: 3_300_000,
      expiredCredits: 2_200_000,
    });
  expect(await read(120_000)).toMatchObject({ plan: "free", availableCredits: 0, lockedCredits: 500_000 });
  const entries = await db.select().from(creditEntries).where(eq(creditEntries.accountId, accountId));
  expect(entries.reduce((s, e) => s + e.amount, 0)).toBe(500_000);
});

it("khóa và hoàn đúng lô, thu hồi nguồn Pro riêng biệt với license cấp tay", async () => {
  const now = Date.now();
  const pro = grant(2_800_000, now - 10_000, now + 60_000);
  const top = grant(1_000_000);
  await db.batch([...paidGrantStatements(db, pro), ...paidGrantStatements(db, top)]);
  expect((await readWallet(db, appId, userId)).access.availableCredits).toBe(3_800_000);
  await db.batch(freezePaidLotStatements(db, { ...top, frozen: true }));
  expect((await readWallet(db, appId, userId)).access.lockedCredits).toBe(1_000_000);
  await db.batch(freezePaidLotStatements(db, { ...top, frozen: false }));
  const reversal = { ...top, amount: 800_000, adjustmentKey: crypto.randomUUID() };
  await db.batch(paidReversalStatements(db, reversal));
  await expect(db.batch(paidReversalStatements(db, { ...reversal, amount: 1 }))).rejects.toThrow();
  await expect(
    db.batch(paidReversalStatements(db, { ...reversal, adjustmentKey: crypto.randomUUID() })),
  ).rejects.toThrow();
  expect(await getPaidLot(db, accountId, top.orderKey)).toMatchObject({ remaining: 200_000, reversed: 800_000 });
  await createLicense(db, appId, { email, plan: "trial", expiresAt: null });
  expect((await getEntitlement(db, appId, userId)).plan).toBe("pro");
  await db.batch(revokePaidPeriodStatements(db, pro));
  expect((await readWallet(db, appId, userId)).access).toMatchObject({
    plan: "trial",
    availableCredits: 0,
    lockedCredits: 200_000,
  });
});
