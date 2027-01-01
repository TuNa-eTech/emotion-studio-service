import type { BillingProduct, OfferValues } from "@app-hub/contracts";
import DodoPayments from "dodopayments";
import { type Problem, type ProductIds, UNIT_CENTS } from "../types.ts";
import type { DodoClient } from "./client.ts";

type Product = DodoPayments.Product;

export async function listProducts(client: DodoClient): Promise<BillingProduct[]> {
  const { items } = await client.products.list({ page_size: 100, archived: false });
  return items.map(({ product_id, name, is_recurring, price, price_detail }) => ({
    id: product_id,
    name: name ?? product_id,
    interval: is_recurring && price_detail?.type === "recurring_price" ? price_detail.payment_frequency_interval.toLowerCase() : null,
    unitCents: price ?? null,
  }));
}

async function loadProduct(client: DodoClient, id: string | null, field: string, problems: Problem[]): Promise<Product | null> {
  if (!id) {
    problems.push({ field, message: "Chưa chọn sản phẩm Dodo Payments" });
    return null;
  }
  try {
    return await client.products.retrieve(id);
  } catch (error) {
    // Không tìm thấy là lỗi cấu hình; lỗi mạng hay khóa thì phải ném ra, không được báo nhầm là sai sản phẩm.
    if (!(error instanceof DodoPayments.APIError) || ![400, 404, 422].includes(error.status ?? 0)) throw error;
    problems.push({ field, message: "Dodo Payments không có sản phẩm này trong tài khoản đang dùng" });
    return null;
  }
}

/** Những cài đặt làm số tiền thu khác giá niêm yết. Khác giá thì đơn không khớp và không được cấp tự động. */
function checkPrice(product: Product, accountId: string, archived: Set<string>, add: (message: string) => void) {
  const { price } = product;
  if (product.business_id !== accountId) add("Sản phẩm thuộc tài khoản khác");
  if (archived.has(product.product_id)) add("Sản phẩm đã lưu trữ");
  if (product.pricing_mode) add("Sản phẩm đang đặt giá riêng theo nước hoặc tiền tệ");
  if (!("currency" in price) || price.currency !== "USD") add("Giá phải tính bằng USD");
  if ("tax_inclusive" in price && price.tax_inclusive) add("Thuế phải tính riêng ngoài giá (tax exclusive)");
  if (("discount_bps" in price && price.discount_bps) || ("discount" in price && price.discount)) add("Sản phẩm đang giảm giá");
  if ("purchasing_power_parity" in price && price.purchasing_power_parity) add("Cần tắt giá theo sức mua (purchasing power parity)");
}

export async function checkProducts(client: DodoClient, accountId: string, ids: ProductIds, values: OfferValues): Promise<Problem[]> {
  const problems: Problem[] = [];
  const at = (field: string) => (message: string) => void problems.push({ field, message });
  const { items } = await client.products.list({ page_size: 100, archived: true });
  const archived = new Set(items.map(({ product_id }) => product_id));

  const pro = await loadProduct(client, ids.proProductId, "proProductId", problems);
  if (pro) {
    const add = at("proProductId");
    checkPrice(pro, accountId, archived, add);
    const { price } = pro;
    if (price.type !== "recurring_price") add("Pro phải là thuê bao");
    else {
      if (price.payment_frequency_count !== 1 || price.payment_frequency_interval !== "Month") add("Pro phải là thuê bao mỗi tháng một lần");
      if (price.trial_period_days) add("Sản phẩm có thời gian dùng thử của Dodo Payments");
      // Thời hạn ngắn hơn thì thuê bao tự hết dù khách không hủy.
      if (price.subscription_period_interval !== "Year" || price.subscription_period_count < 10)
        add("Thời hạn thuê bao phải dài, nên đặt 20 năm");
      if (price.price !== values.proPriceCents)
        at("proPriceCents")(`Dodo Payments đang bán ${price.price} cent, cấu hình là ${values.proPriceCents} cent`);
    }
  }

  const topUp = await loadProduct(client, ids.topUpProductId, "topUpProductId", problems);
  if (topUp) {
    const add = at("topUpProductId");
    checkPrice(topUp, accountId, archived, add);
    const { price } = topUp;
    if (price.type !== "one_time_price") add("Nạp thêm phải là sản phẩm mua một lần");
    else {
      if (price.pay_what_you_want) add("Nạp thêm không được để khách tự nhập giá");
      if (price.price !== UNIT_CENTS) add("Mỗi đơn vị phải có giá đúng 1 USD");
    }
  }
  return problems;
}

/** Tạo đúng theo bảng giá: thuế tính ngoài, không giảm giá, không đổi giá theo nước. Tên này hiện trên hóa đơn của khách. */
export async function createProducts(client: DodoClient, values: OfferValues, app: string) {
  const common = { currency: "USD" as const, discount_bps: 0, purchasing_power_parity: false, tax_inclusive: false };
  const pro = await client.products.create({
    name: `${app} Pro`,
    tax_category: "saas",
    price: {
      ...common,
      type: "recurring_price",
      price: values.proPriceCents,
      payment_frequency_count: 1,
      payment_frequency_interval: "Month",
      subscription_period_count: 20,
      subscription_period_interval: "Year",
      trial_period_days: 0,
    },
  });
  const topUp = await client.products.create({
    name: `${app} credits`,
    tax_category: "saas",
    price: { ...common, type: "one_time_price", price: UNIT_CENTS, pay_what_you_want: false },
  });
  return { proProductId: pro.product_id, topUpProductId: topUp.product_id };
}
