import type {
  GrantTarget,
  ManualGrant,
  ManualSalesImport,
  ManualSalesList,
  ManualSalesPreview,
} from "@app-hub/contracts";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import { createAdminApp } from "../src/routes/admin/index.ts";
import { requireApp } from "../src/services/apps.ts";
import { applyManualSales } from "../src/services/reports/manual-sales.ts";
import { admin, createTestApp, signIn } from "./helpers.ts";

let appId: string, email: string, userId: string, grants: string, path: string;
beforeEach(async () => {
  const app = await createTestApp();
  appId = (await requireApp(createDb(env.DB), app)).id;
  grants = "/apps/" + app + "/manual-grants";
  path = "/apps/" + app + "/reports/manual-sales/";
  email = crypto.randomUUID() + "@example.test";
  await signIn(email);
  userId = (await admin<GrantTarget>("POST", grants + "/lookup", { email })).user!.id;
});
const sale = (reference: string, currency: "VND" | "USD" = "VND"): ManualGrant => ({
  email,
  userId,
  requestKey: crypto.randomUUID(),
  license: null,
  credits: 1000,
  note: "",
  payment: { channel: "Đại lý", reference, currency, amountMinor: currency === "VND" ? 250000 : 1000 },
});
const list = (body = {}) => admin<ManualSalesList>("POST", path + "list", body);
const preview = (lines: ManualSalesImport["lines"], reason = "Kiểm tra chứng từ") =>
  admin<ManualSalesPreview>("POST", path + "preview", { lines, reason });
const line = (s: ManualGrant, feeMinor = 0, revision = 0) => ({
  requestKey: s.requestKey,
  revision,
  feeMinor,
  vndPerUsd: s.payment?.currency === "VND" ? 25000 : null,
});
const audit = async (s: ManualGrant) =>
  (
    await env.DB.prepare("select * from manual_sale_finance_changes where requestKey=? order by revision")
      .bind(s.requestKey)
      .all()
  ).results;

it("ghi phí 0 khi lập đơn, giữ biên nhận gốc sau khi sửa tỷ giá, phí và phát lại", async () => {
  const s = sale("DH-VND");
  const input = { ...s, payment: { ...s.payment!, feeMinor: 0, vndPerUsd: 24500 } };
  const saved = await admin<ManualGrant>("POST", grants, input);
  // API và tab CMS cũ chỉ nhận bốn trường thanh toán ban đầu.
  const stored = await env.DB.prepare("select payment from manual_grants where requestKey=?")
    .bind(s.requestKey)
    .first<string>("payment");
  expect(JSON.parse(stored!)).toEqual(s.payment);
  expect(saved.payment).toEqual(input.payment);
  expect((await list()).items).toHaveLength(0);
  expect((await list({ missing: false, search: "dh-vnd" })).items).toMatchObject([
    { vndPerUsd: 24500, feeMinor: 0, revision: 1, actor: "editor@example.com" },
  ]);
  const lines = [line(s, 12500, 1)];
  const { revision, rows } = await preview(lines);
  expect(rows).toMatchObject([{ feeMinor: 0, vndPerUsd: 24500, nextRate: 25000, nextFee: 12500 }]);
  const change = { lines, revision, reason: "Kiểm tra chứng từ" };
  await admin("POST", path + "apply", { ...change, reason: "Lý do thay đổi" }, 409);
  await admin("POST", path + "apply", change);
  await admin("POST", path + "apply", change, 409);
  expect(await admin("POST", grants, input)).toEqual(saved);
  expect(await admin("POST", grants + "/history", { includeFinance: true })).toEqual({ items: [saved], next: null });
  const previous = { ...saved, payment: s.payment };
  expect(await admin("POST", grants + "/history", {})).toEqual({ items: [previous], next: null });
  await admin("POST", grants, { ...input, payment: { ...input.payment, feeMinor: 1 } }, 409);
  expect(await audit(s)).toMatchObject([
    { revision: 1, feeMinor: 0, previousRate: null, vndPerUsd: 24500 },
    { revision: 2, previousFee: 0, feeMinor: 12500, previousRate: 24500, vndPerUsd: 25000, reason: change.reason },
  ]);
  expect((await list({ missing: false })).items[0]?.feeMinor).toBe(12500);
  expect((await admin<GrantTarget>("POST", grants + "/lookup", { email })).access?.manualCredits).toBe(1000);
});

it("đối soát cùng lúc đơn VND và USD cũ, loại quà tặng và đơn hủy", async () => {
  const vnd = sale("DH-VND");
  const usd = sale("DH-USD", "USD");
  const pending = { ...sale("DH-CHO"), email: "later@example.test", userId: null };
  for (const s of [vnd, usd, pending, { ...sale("BÙ"), note: "Quà tặng", payment: null }])
    await admin("POST", grants, s);
  await admin("POST", grants + "/" + pending.requestKey + "/cancel", {});
  expect((await list()).items).toMatchObject([
    { reference: "DH-USD", feeMinor: null },
    { reference: "DH-VND", vndPerUsd: null },
  ]);
  const lines = [line(vnd), line(usd, 25)];
  const { revision } = await preview(lines);
  expect(await admin("POST", path + "apply", { lines, reason: "Kiểm tra chứng từ", revision })).toEqual({ count: 2 });
  expect((await list()).items).toHaveLength(0);
  expect((await list({ missing: false })).items).toMatchObject([
    { currency: "USD", vndPerUsd: null, feeMinor: 25 },
    { currency: "VND", vndPerUsd: 25000, feeMinor: 0 },
  ]);
  expect(await admin("POST", grants, vnd)).toMatchObject({ payment: vnd.payment });
  await admin("POST", grants, { ...vnd, payment: { ...vnd.payment!, feeMinor: 0, vndPerUsd: 25000 } }, 409);
});

it("hủy xen giữa lần kiểm tra cuối và lúc ghi làm hủy cả lô, gồm cả lịch sử", async () => {
  const a = sale("A");
  const b = { ...sale("B"), email: "later@example.test", userId: null };
  await admin("POST", grants, a);
  await admin("POST", grants, b);
  const lines = [line(a), line(b)];
  const { revision } = await preview(lines);
  const db = {
    prepare: env.DB.prepare.bind(env.DB),
    async batch(statements: D1PreparedStatement[]) {
      await admin("POST", grants + "/" + b.requestKey + "/cancel", {});
      return env.DB.batch(statements);
    },
  } as D1Database;
  await expect(
    applyManualSales(db, appId, "editor@example.com", { lines, revision, reason: "Kiểm tra chứng từ" }),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(await audit(a)).toHaveLength(0);
  expect(await audit(b)).toHaveLength(0);
  expect((await list()).items).toMatchObject([{ reference: "A", revision: 0 }]);
});

it("kiểm tra phạm vi, vai trò, đơn trùng, tỷ giá theo tiền tệ và số phí", async () => {
  const usd = sale("DH-USD", "USD");
  const vnd = sale("DH-VND");
  await admin("POST", grants, { ...usd, payment: { ...usd.payment!, feeMinor: 0, vndPerUsd: 25000 } }, 400);
  await admin("POST", grants, { ...vnd, payment: { ...vnd.payment!, feeMinor: 0 } }, 400);
  await admin("POST", grants, { ...vnd, payment: { ...vnd.payment!, feeMinor: -1, vndPerUsd: 25000 } }, 400);
  await admin("POST", grants, usd);
  const input = { lines: [line(usd)], reason: "Kiểm tra" };
  await admin("POST", path + "preview", { ...input, lines: [line(usd), line(usd)] }, 400);
  await admin("POST", path + "preview", { ...input, lines: [{ ...line(usd), vndPerUsd: 25000 }] }, 400);
  const other = "/apps/" + (await createTestApp()) + "/reports/manual-sales/";
  await admin("POST", other + "preview", input, 409);
  const api = createAdminApp(async () => ({ email: "editor@example.com" }));
  const request = (route: string, roles: string[], body: object) =>
    api.fetch(
      new Request("https://example.org/api" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { ...env, AI_ADMIN_GRANTS: JSON.stringify({ "editor@example.com": { [appId]: roles } }) },
    );
  expect((await request(path + "list", ["review"], {})).status).toBe(403);
  expect((await request(path + "list", ["view"], {})).status).toBe(200);
  expect((await request(path + "preview", ["view"], input)).status).toBe(403);
  expect((await request(path + "apply", ["view"], { ...input, revision: "0".repeat(64) })).status).toBe(403);
});

it("phân trang ổn định và ghi đúng 50 đơn cũ trong một lô", async () => {
  const sales = Array.from({ length: 51 }, (_, i) => ({
    ...sale("DH-" + i, "USD"),
    userId: null,
    email: "later@example.test",
  }));
  for (const s of sales) await admin("POST", grants, s);
  const first = await list();
  expect(first.items).toHaveLength(50);
  expect(first.next).toBe(sales[1]?.requestKey);
  const all = sales.map((s) => line(s));
  await admin("POST", path + "preview", { lines: all, reason: "Kiểm tra chứng từ" }, 400);
  const lines = all.slice(1);
  const { revision } = await preview(lines);
  expect(await admin("POST", path + "apply", { lines, revision, reason: "Kiểm tra chứng từ" })).toEqual({ count: 50 });
  expect((await list({ before: first.next })).items).toMatchObject([{ reference: "DH-0", feeMinor: null }]);
  expect((await list()).items).toHaveLength(1);
});
