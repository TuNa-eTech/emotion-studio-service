import { isDeepStrictEqual } from "node:util";
import { environmentFor } from "../../config/environments.ts";
import { App } from "../../packages/contracts/src/apps.ts";
import { BillingOffer, BillingOverview, BillingProduct, OfferCheck } from "../../packages/contracts/src/billing.ts";
import { APP } from "./hub.ts";

const billing = `/apps/${APP}/billing`;
const offers = `${billing}/offers`;
const reason = "Chuẩn bị Polar Sandbox cho desktop local";

// Giữ đồng bộ với DEFAULT_OFFER của API. Dừng nếu giá hoặc quyền lợi thay đổi.
const defaults = {
  proPriceCents: 999,
  proCredits: 2_800_000,
  creditsPerUsd: 200_000,
  minTopUpUsd: 5,
  maxTopUpUsd: 1000,
  feeEstimateBps: 650,
  feeEstimateFixedCents: 50,
};

type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

const client =
  (signal: AbortSignal) =>
  async <T>(schema: Schema<T>, path: string, method = "GET", body?: unknown): Promise<T> => {
    const action = `${method} ${path}`;
    let response: Response;
    let data: unknown;
    try {
      response = await fetch(`http://localhost:5473/api${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
      if (response.ok) data = await response.json();
    } catch {
      throw new Error(`Không đọc được ${action}. Kiểm tra CMS local cổng 5473 và API Sandbox.`);
    }
    if (!response.ok) throw new Error(`${action} trả về HTTP ${response.status}. Kiểm tra CMS local rồi chạy lại.`);
    const result = schema.safeParse(data);
    if (!result.success) throw new Error(`${action} trả dữ liệu sai định dạng. Kiểm tra phiên bản CMS và API local.`);
    return result.data;
  };

function guard(state: BillingOverview) {
  const polar = environmentFor("development").polar;
  if (
    !polar.enabled ||
    polar.environment !== "sandbox" ||
    !polar.organizationId ||
    state.environment !== "sandbox" ||
    state.organizationId !== polar.organizationId
  ) {
    throw new Error("Sai môi trường hoặc tổ chức Polar. Kiểm tra cấu hình Sandbox của API local.");
  }
  if (!state.allowedByConfig || !state.apiTokenSet || !state.webhookSecretSet || !state.ledgerReady) {
    throw new Error("API Sandbox chưa sẵn sàng. Kiểm tra cấu hình bán hàng, token, webhook và ví local.");
  }
}

function validate(offer: BillingOffer, status: "draft" | "published") {
  const { proProductId, topUpProductId, ...prices } = offer.values;
  if (offer.status !== status || offer.environment !== "sandbox" || offer.unbound || !isDeepStrictEqual(prices, defaults)) {
    throw new Error("Bản giá không đúng mặc định Sandbox. Kiểm tra mục Thanh toán trong CMS local.");
  }
  if (status === "published" && (!proProductId || !topUpProductId || proProductId === topUpProductId)) {
    throw new Error("Kiểm tra hai mã sản phẩm trên bản giá đã công bố trong CMS local.");
  }
}

async function prepareDraft(cms: ReturnType<typeof client>) {
  const rows = await cms(BillingOffer.array(), `${offers}/init`, "POST");
  const draft = rows[0];
  if (!draft || rows.length !== 1) throw new Error("Cần đúng một bản nháp mặc định. Kiểm tra Thanh toán trong CMS local.");
  validate(draft, "draft");

  const products = await cms(BillingProduct.array(), `${billing}/providers/polar/products`);
  // API chỉ trả trang đầu, nên không suy đoán tính duy nhất khi đủ 100 dòng.
  if (products.length >= 100) throw new Error("Danh sách Polar có thể chưa đầy đủ. Hãy chọn sản phẩm và công bố trong CMS local.");
  function match(interval: string | null, cents: number, label: string) {
    const matches = products.filter((p) => p.interval === interval && p.unitCents === cents);
    if (matches.length !== 1 || !matches[0])
      throw new Error(`Cần đúng một sản phẩm ${label}. Kiểm tra Polar Sandbox trong CMS local.`);
    return matches[0].id;
  }
  const proProductId = match("month", defaults.proPriceCents, "Pro 9,99 USD/tháng");
  const topUpProductId = match(null, 100, "nạp 1 USD/đơn vị");
  const old = draft.values;
  if (
    proProductId === topUpProductId ||
    (old.proProductId && old.proProductId !== proProductId) ||
    (old.topUpProductId && old.topUpProductId !== topUpProductId)
  ) {
    throw new Error("Mã sản phẩm không khớp. Kiểm tra bản nháp và sản phẩm Polar Sandbox trong CMS local.");
  }
  if (old.proProductId && old.topUpProductId) return draft;
  const values = { ...old, proProductId, topUpProductId };
  const updated = await cms(BillingOffer, `${offers}/${draft.id}`, "PATCH", { revision: draft.revision, values, reason });
  validate(updated, "draft");
  if (updated.id !== draft.id || !isDeepStrictEqual(updated.values, values))
    throw new Error("Bản nháp đã thay đổi. Kiểm tra CMS local.");
  return updated;
}

export async function ensureSandboxOffer(signal = new AbortController().signal): Promise<void> {
  const cms = client(signal);
  const apps = await cms(App.array(), "/apps");
  if (!apps.some(({ slug }) => slug === APP)) {
    const app = await cms(App, "/apps", "POST", { slug: APP, name: "Emotion Studio", tagline: "Dựng video bằng chat và timeline" });
    if (app.slug !== APP) throw new Error("Kiểm tra mã ứng dụng Emotion Studio trong CMS local.");
  }

  let state = await cms(BillingOverview, `${billing}/overview`);
  guard(state);
  const offer = state.published ?? (await prepareDraft(cms));
  validate(offer, state.published ? "published" : "draft");
  const path = `${offers}/${offer.id}`;
  const check = await cms(OfferCheck, `${path}/check`, "POST");
  if (!check.ok || check.problems.length) throw new Error("Đối chiếu Polar thất bại. Xem chi tiết trong Thanh toán của CMS local.");
  if (!state.published) {
    const published = await cms(BillingOffer, `${path}/publish`, "POST", { revision: offer.revision, reason });
    validate(published, "published");
    state = await cms(BillingOverview, `${billing}/overview`);
  }
  function verifyPublished(current: BillingOverview) {
    guard(current);
    if (current.published?.id !== offer.id || !isDeepStrictEqual(current.published.values, offer.values)) {
      throw new Error("Bản giá đang bán đã thay đổi. Kiểm tra CMS local trước khi mở bán.");
    }
    validate(current.published, "published");
  }
  verifyPublished(state);
  if (!state.salesEnabled) {
    state = await cms(BillingOverview, `${billing}/sales`, "PUT", { enabled: true, reason });
    verifyPublished(state);
  }
  if (!state.salesEnabled || !state.selling) throw new Error("Chưa mở bán được. Kiểm tra Thanh toán trong CMS local.");
}
