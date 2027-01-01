import type { BillingProduct, OfferValues } from "@app-hub/contracts";
import { PolarClientError } from "@polar-sh/sdk";
import { type Problem, type ProductIds, UNIT_CENTS } from "../types.ts";
import type { PolarClient } from "./config.ts";

type Product = Awaited<ReturnType<PolarClient["products"]["get"]>>;

export async function listProducts(client: PolarClient, organizationId: string): Promise<BillingProduct[]> {
  const { items } = await client.products.list({ organization_id: organizationId, is_archived: false, limit: 100 });
  return items.map(({ id, name, recurring_interval, prices }) => {
    const price = prices.find(({ is_archived }) => !is_archived);
    const unitCents =
      price?.amount_type === "fixed"
        ? price.price_amount
        : price?.amount_type === "unit_based"
          ? Number(price.tiers.tiers[0]?.unit_amount ?? Number.NaN)
          : null;
    return { id, name, interval: recurring_interval, unitCents: Number.isFinite(unitCents) ? unitCents : null };
  });
}

async function loadProduct(client: PolarClient, id: string | null, field: string, problems: Problem[]): Promise<Product | null> {
  if (!id) {
    problems.push({ field, message: "Chưa chọn sản phẩm Polar" });
    return null;
  }
  try {
    return await client.products.get(id);
  } catch (error) {
    // Không tìm thấy là lỗi cấu hình; lỗi mạng hay token thì phải ném ra, không được báo nhầm là sai sản phẩm.
    if (!(error instanceof PolarClientError) || ![404, 422].includes(error.statusCode)) throw error;
    problems.push({ field, message: "Polar không có sản phẩm này trong tổ chức đang dùng" });
    return null;
  }
}

function checkProduct(product: Product, organizationId: string, add: (message: string) => void) {
  if (product.organization_id !== organizationId) add("Sản phẩm thuộc tổ chức khác");
  if (product.is_archived) add("Sản phẩm đã lưu trữ");
  if (product.trial_interval) add("Sản phẩm có thời gian dùng thử của Polar");
  const prices = product.prices.filter((price) => !price.is_archived);
  if (prices.length !== 1) add(`Cần đúng một giá đang bán, hiện có ${prices.length}`);
  const price = prices[0];
  if (price && "price_currency" in price && price.price_currency !== "usd") add("Giá phải tính bằng USD");
  // Giá đã gồm thuế thì tiền thực thu thấp hơn giá niêm yết và đơn sẽ không khớp.
  if (price && "tax_behavior" in price && price.tax_behavior !== "exclusive") add("Thuế phải tính riêng ngoài giá (tax exclusive)");
  return price;
}

/** Đối chiếu một bản giá với Polar. Không sửa gì ở cả hai bên. */
export async function checkProducts(client: PolarClient, organizationId: string, ids: ProductIds, values: OfferValues): Promise<Problem[]> {
  const problems: Problem[] = [];
  const at = (field: string) => (message: string) => void problems.push({ field, message });

  const pro = await loadProduct(client, ids.proProductId, "proProductId", problems);
  if (pro) {
    const add = at("proProductId");
    if (pro.recurring_interval !== "month" || pro.recurring_interval_count !== 1) add("Pro phải là thuê bao mỗi tháng một lần");
    const price = checkProduct(pro, organizationId, add);
    if (price && price.amount_type !== "fixed") add("Pro phải có giá cố định");
    if (price?.amount_type === "fixed" && price.price_amount !== values.proPriceCents) {
      at("proPriceCents")(`Polar đang bán ${price.price_amount} cent, cấu hình là ${values.proPriceCents} cent`);
    }
  }

  const topUp = await loadProduct(client, ids.topUpProductId, "topUpProductId", problems);
  if (topUp) {
    const add = at("topUpProductId");
    if (topUp.recurring_interval) add("Nạp thêm phải là sản phẩm mua một lần");
    const price = checkProduct(topUp, organizationId, add);
    if (price && price.amount_type !== "unit_based") add("Nạp thêm phải tính giá theo số lượng");
    if (price?.amount_type === "unit_based") {
      const { tiers } = price.tiers;
      if (tiers.some((tier) => Number(tier.unit_amount) !== UNIT_CENTS)) add("Mỗi đơn vị phải có giá đúng 1 USD ở mọi mức");
      const bound = tiers.at(-1)?.bound ?? null;
      if (bound !== null && bound < values.maxTopUpUsd) at("maxTopUpUsd")(`Polar chỉ cho mua tối đa ${bound} đơn vị`);
      if ((price.minimum_units ?? 1) > values.minTopUpUsd) at("minTopUpUsd")(`Polar yêu cầu tối thiểu ${price.minimum_units} đơn vị`);
    }
  }
  return problems;
}
