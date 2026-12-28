import { env } from "cloudflare:workers";
import {
  type AiAccess,
  type GrantHistory,
  type GrantReceipt,
  type GrantTarget,
  type ManualGrant,
} from "@app-hub/contracts";
import { beforeEach, expect, it } from "vitest";
import { admin, createTestApp, publicFetch, signIn } from "./helpers.ts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { createDb } from "../src/db/client.ts";
import { user } from "../src/db/schema/index.ts";
import { eq } from "drizzle-orm";
import { requireApp } from "../src/services/apps.ts";
import { ensureAccount } from "../src/services/credits.ts";
import { paidGrantStatements } from "../src/services/paid-credits.ts";

const db = createDb(env.DB);
let app: string, email: string, root: string, token: string, userId: string;
const lookup = () => admin<GrantTarget>("POST", root + "/lookup", { email: " " + email.toUpperCase() + " " });
const me = async (path = "/ai/access", slug = app) => {
  const r = await publicFetch("/v1/me/apps/" + slug + path, { headers: { Authorization: "Bearer " + token } });
  expect(r.status).toBe(200);
  return r.json() as Promise<AiAccess>;
};
const sale = (): ManualGrant => ({
  email,
  userId,
  requestKey: crypto.randomUUID(),
  license: { plan: "pro", expiresAt: new Date(Date.now() + 86400000).toISOString(), expectedUpdatedAt: null },
  credits: 300_000,
  note: "Ghi chú nội bộ",
  payment: { channel: "Chuyển khoản", reference: "DH-435", currency: "VND", amountMinor: 250000 },
});
const submit = (body: object, status = 200) => admin<GrantReceipt>("POST", root, body, status);
const history = (search?: string) => admin<GrantHistory>("POST", root + "/history", { search });

beforeEach(async () => {
  app = await createTestApp();
  root = "/apps/" + app + "/manual-grants";
  email = crypto.randomUUID() + "@example.test";
  token = await signIn(email);
  userId = (
    (await (await publicFetch("/v1/me", { headers: { Authorization: "Bearer " + token } })).json()) as { id: string }
  ).id;
});

it("license cũ hết hạn không thể cấp lại qua POST cũ, gia hạn kèm credit cập nhật ngay phiên desktop", async () => {
  const path = "/apps/" + app + "/licenses";
  const expired = { email, plan: "trial", expiresAt: "2020-01-01T00:00:00Z" };
  await admin("POST", path, expired, 201);
  await admin("POST", path, { email, plan: "pro", expiresAt: null }, 409);
  expect(await me()).toMatchObject({ plan: "free" });
  const existing = (await lookup()).license!;
  const input = sale();
  input.license!.expectedUpdatedAt = existing.updatedAt;
  const receipt = await submit(input);
  expect(receipt).toMatchObject({ ...input, actor: "editor@example.com" });
  const target = await lookup();
  expect(target.license).toMatchObject({ id: existing.id, status: "active", plan: "pro" });
  expect(target.access).toEqual(await me());
  expect(target.access).toMatchObject({
    plan: "pro",
    availableCredits: 300000,
    manualCredits: 300000,
    hasPolarCredits: false,
  });
  expect(await me("/entitlement")).toEqual({ plan: "pro", active: true, expiresAt: input.license!.expiresAt });
  expect(await me("/credits")).toMatchObject({ balance: 300000 });
  expect(await me("/credits/entries")).toMatchObject([{ kind: "grant", amount: 300000, source: "manual" }]);
  expect(JSON.stringify(await me("/credits/entries"))).not.toMatch(/DH-435|nội bộ|editor@|Chuyển khoản/);
  expect(await me("/ai/access", await createTestApp())).toMatchObject({ plan: "free", availableCredits: 0 });
  await admin("PATCH", path + "/" + existing.id, { status: "revoked", expectedUpdatedAt: existing.updatedAt }, 409);
  await admin("PATCH", path + "/" + existing.id, { status: "revoked", expectedUpdatedAt: target.license!.updatedAt });
  expect(await me()).toMatchObject({ plan: "free", availableCredits: 300000, lockedCredits: 0 });
  expect(await submit(input)).toEqual(receipt);
  expect((await lookup()).license?.status).toBe("revoked");
});
it("đơn cấp trước chỉ nhận sau khi xác minh, đúng app, đúng tài khoản, một lần kể cả web và desktop mở cùng lúc", async () => {
  email = crypto.randomUUID() + "@example.com";
  const input = { ...sale(), email: " " + email.toUpperCase() + " ", userId: null };
  expect((await lookup()).user).toBeNull();
  expect(await submit(input)).toMatchObject({ email, userId: null, receivedAt: null });
  expect(await lookup()).toMatchObject({ user: null, pendingLicense: true });
  await submit({ ...input, requestKey: crypto.randomUUID(), payment: null }, 409);
  expect(await me()).toMatchObject({ plan: "free", availableCredits: 0 });
  token = await signIn(email);
  const { user: u } = await lookup();
  expect(u?.email).toBe(email);
  expect(await me("/ai/access", await createTestApp())).toMatchObject({ availableCredits: 0 });
  expect((await history()).items[0]?.receivedAt).toBeNull();
  const [access, entitlement] = await Promise.all([me(), me("/entitlement")]);
  expect(access).toMatchObject({ plan: "pro", availableCredits: 300000 });
  expect(entitlement).toMatchObject({ active: true, plan: "pro" });
  expect(await me("/credits/entries")).toHaveLength(1);
  expect((await submit(input)).receivedAt).toBeTruthy();
  await admin("POST", root + "/" + input.requestKey + "/cancel", {}, 409);
  expect(await me("/credits/entries")).toHaveLength(1);
});

it("chưa xác minh không thể nhận bằng phiên cũ hoặc cấp trực tiếp, lần đầu xác minh nhận cả hai khoản", async () => {
  await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId));
  await admin("POST", "/apps/" + app + "/licenses", { email, plan: "pro", expiresAt: null }, 404);
  await admin(
    "POST",
    "/apps/" + app + "/credits/grants",
    { email, requestKey: crypto.randomUUID(), amount: 100, note: "Thử" },
    404,
  );
  const input = { ...sale(), license: null, payment: null };
  await submit(input, 409);
  expect((await lookup()).user).toBeNull();
  await submit({ ...input, userId: null });
  await submit({ ...input, userId: null, credits: 200, requestKey: crypto.randomUUID() });
  expect(await me()).toMatchObject({ plan: "free", availableCredits: 0 });
  expect((await history()).items.every((r) => !r.receivedAt)).toBe(true);
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  expect(await me()).toMatchObject({ plan: "free", availableCredits: 300200 });
  expect(await me("/credits/entries")).toHaveLength(2);
});

it("không ghi nhận thanh toán chỉ để giữ nguyên hoặc rút ngắn gói đang có", async () => {
  const initial = sale();
  await submit({ ...initial, credits: 0, payment: null });
  const current = (await lookup()).license!;
  const renewal = { ...sale(), credits: 0 };
  const license = { ...initial.license!, expectedUpdatedAt: current.updatedAt };
  await submit({ ...renewal, license }, 422);
  await submit({ ...renewal, license: { ...license, expectedUpdatedAt: current.updatedAt.replace("Z", "0Z") } }, 422);
  await submit({ ...renewal, license: { ...license, expiresAt: new Date(Date.now() + 3600000).toISOString() } }, 422);
  expect((await history()).items).toHaveLength(1);
  expect((await lookup()).license).toEqual(current);
  const extended = { ...renewal, license: { ...license, expiresAt: null } };
  const receipt = await submit(extended);
  expect(await submit(extended)).toEqual(receipt);
  expect((await lookup()).license?.expiresAt).toBeNull();
  expect((await history()).items).toHaveLength(2);
});

it("API cũ không thể chèn license trước khi khách nhận đơn đang chờ", async () => {
  email = crypto.randomUUID() + "@example.com";
  await submit({ ...sale(), userId: null });
  token = await signIn(email);
  await admin("POST", "/apps/" + app + "/licenses", { email, plan: "trial", expiresAt: null }, 409);
  expect(await me()).toMatchObject({ plan: "pro", availableCredits: 300000 });
  expect((await history()).items[0]?.receivedAt).toBeTruthy();
});

it("hủy đơn chờ trước khi xác minh, không thể dùng lại chứng từ hoặc cộng lại khi phát lại", async () => {
  email = crypto.randomUUID() + "@example.com";
  const input = { ...sale(), userId: null, license: null };
  await submit(input);
  const cancel = () => admin("POST", root + "/" + input.requestKey + "/cancel", {});
  expect(await cancel()).toMatchObject({ cancelledBy: "editor@example.com" });
  expect(await cancel()).toMatchObject({ cancelledBy: "editor@example.com" });
  token = await signIn(email);
  expect(await me()).toMatchObject({ availableCredits: 0 });
  expect((await submit(input)).cancelledAt).toBeTruthy();
  await submit({ ...input, requestKey: crypto.randomUUID() }, 409);
  expect(await me("/credits/entries")).toHaveLength(0);
});

it("cùng mã chỉ có một lần cấp, mã đơn chỉ dùng một lần trong app, kiểm tra đồng thời và tìm chứng từ", async () => {
  const input = sale();
  const results = await Promise.all([submit(input), submit(input)]);
  expect(results[0]).toEqual(results[1]);
  await submit({ ...input, note: "Đổi nội dung" }, 409);
  await submit(
    { ...input, requestKey: crypto.randomUUID(), payment: { ...input.payment!, reference: " dh-435 " } },
    409,
  );
  expect(await history(email.toUpperCase())).toEqual({ items: [results[0]], next: null });
  expect(await history("dh-435")).toEqual(await history(email));
  expect((await history("khác")).items).toEqual([]);
  expect(await me("/credits/entries")).toHaveLength(1);
});

it("sai tài khoản, license vừa sửa hoặc dữ liệu không hợp lệ không được cộng credit", async () => {
  const input = sale();
  await submit({ ...input, userId: "wrong" }, 409);
  await submit({ ...input, userId: null }, 409);
  await submit({ ...input, credits: -1 }, 400);
  await submit({ ...input, credits: 0.25 }, 400);
  await submit({ ...input, credits: 10000001 }, 400);
  await submit({ ...input, license: null, credits: 0 }, 400);
  await submit({ ...input, license: { ...input.license!, expiresAt: "2020-01-01T00:00:00Z" } }, 422);
  const grant = { ...input, credits: 0, payment: null };
  await submit(grant);
  const license = (await lookup()).license!;
  const renewal = { ...sale(), license: { ...input.license!, expectedUpdatedAt: license.updatedAt } };
  await admin("PATCH", "/apps/" + app + "/licenses/" + license.id, { status: "revoked" });
  await submit(renewal, 409);
  expect((await history()).items).toHaveLength(1);
  expect(await me("/credits/entries")).toHaveLength(0);
});

it("lọc và phân trang đơn chờ theo ứng dụng, không lặp lại dòng khi có đơn mới", async () => {
  const waiting = { ...sale(), userId: null, email: "waiting@example.test", payment: null, license: null };
  for (let n = 0; n < 26; n++) await submit({ ...waiting, credits: n + 1, requestKey: crypto.randomUUID() });
  await submit(sale());
  const page = (before?: string | null) => admin<GrantHistory>("POST", root + "/history", { pending: true, before });
  const first = await page();
  expect(first.items).toHaveLength(25);
  expect(first.items.at(0)?.credits).toBe(26);
  expect(first.next).toBe(first.items.at(-1)?.requestKey);
  await submit(waiting);
  const second = await page(first.next);
  expect(second.items.map((r) => r.credits)).toEqual([1]);
  expect(second.next).toBeNull();
  const other = "/apps/" + (await createTestApp()) + "/manual-grants";
  await admin("POST", other + "/" + waiting.requestKey + "/cancel", {}, 404);
  expect((await admin<GrantHistory>("POST", other + "/history", {})).items).toHaveLength(0);
});

it("không có quyền đối soát thì không được cấp tiền hoặc xem ví ngoài phạm vi", async () => {
  const api = createAdminApp(async () => ({ email: "editor@example.com" }));
  const appId = (await requireApp(db, app)).id;
  const call = (path: string, body: unknown, roles: string[]) =>
    api.fetch(
      new Request("https://example.org/api" + root + path, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      }),
      { ...env, AI_ADMIN_GRANTS: JSON.stringify({ "editor@example.com": { [appId]: roles } }), ENVIRONMENT: "staging" },
    );
  expect((await call("", sale(), ["view"])).status).toBe(403);
  expect((await call("", { ...sale(), credits: 0 }, ["view"])).status).toBe(403);
  expect((await call("", { ...sale(), payment: null }, ["view"])).status).toBe(403);
  expect((await call("/history", {}, [])).status).toBe(403);
  expect(await (await call("/lookup", { email }, [])).json()).toMatchObject({ access: null });
  expect((await call("", { ...sale(), payment: null, credits: 0 }, [])).status).toBe(200);
  expect((await call("", { ...sale(), license: null }, ["review"])).status).toBe(200);
  expect((await history()).items).toHaveLength(2);
});

it("credit cấp tay dùng được cho Free, không mở phần nạp Polar cho tới khi có Pro", async () => {
  const appId = (await requireApp(db, app)).id;
  const { id: accountId } = await ensureAccount(db, appId, userId);
  await db.batch(
    paidGrantStatements(db, {
      accountId,
      kind: "topup",
      orderKey: crypto.randomUUID(),
      amount: 800,
      valueCents: 100,
      offerVersion: "v1",
    }),
  );
  await submit({ ...sale(), license: null, payment: null });
  expect(await me()).toMatchObject({
    plan: "free",
    manualCredits: 300000,
    availableCredits: 300000,
    lockedCredits: 800,
  });
  expect(await me("/entitlement")).toMatchObject({ active: false, plan: null });
  await submit({ ...sale(), credits: 0 });
  expect(await me()).toMatchObject({ plan: "pro", availableCredits: 300800, hasPolarCredits: true });
});
