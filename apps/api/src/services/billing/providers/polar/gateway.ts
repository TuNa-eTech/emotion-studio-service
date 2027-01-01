import { PolarClientError } from "@polar-sh/sdk";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { AppError } from "../../../../lib/errors.ts";
import { stamp } from "../keys.ts";
import { type Change, type Gateway, type Item, ProviderUnavailable, type Resource } from "../types.ts";
import { assertPolarUrl, polarClient, type PolarConfig } from "./config.ts";
import { polarResource } from "./module.ts";
import { PolarCheckout, PolarDispute, PolarEvent, PolarOrder, PolarRefund, PolarSubscription } from "./payloads.ts";
import { checkProducts, listProducts } from "./products.ts";

const PAGE_SIZE = 100;
const TYPE: Record<Resource, string> = {
  orders: "order.updated",
  subscriptions: "subscription.updated",
  refunds: "refund.updated",
  disputes: "dispute.updated",
};

interface Raw {
  id: string;
  created_at: string;
  modified_at: string | null;
}
/** Polar ghi mốc sửa trên mọi mục, nên so mốc là biết có gì mới. */
function toItem(raw: Raw): Item {
  const at = stamp(raw);
  return { id: raw.id, createdAt: raw.created_at, data: raw, known: (local) => local.at >= at, version: at };
}

const invalidSignature = () => new AppError("forbidden", "Chữ ký không hợp lệ");
const unreadable = () => new AppError("bad_request", "Nội dung không hợp lệ");

export function polarGateway(config: PolarConfig): Gateway {
  const { environment, organizationId, webhookSecret } = config;
  const connected = polarClient(config);
  const client = () => {
    if (!connected) throw new ProviderUnavailable("Polar");
    return connected;
  };

  return {
    provider: "polar",
    environment,
    organizationId,
    name: "Polar",
    canCall: connected !== null,
    canReceive: webhookSecret !== null,

    async verify(headers, body) {
      // SDK làm tròn thời gian khi kiểm tra chữ ký. Chỉ chấp nhận giây nguyên đúng như Polar gửi.
      if (!webhookSecret || !/^[1-9]\d{0,11}$/.test(headers.get("webhook-timestamp") ?? "")) throw invalidSignature();
      try {
        await webhooks.validateEvent(body, Object.fromEntries(headers), webhookSecret);
      } catch (error) {
        if (error instanceof webhooks.PolarWebhookVerificationError) throw invalidSignature();
        // SDK kiểm tra chữ ký trước rồi mới tới loại sự kiện, nên tới đây chữ ký đã đúng.
        // SDK 1.0 chưa biết `dispute.*` dù Polar có gửi; không được bỏ các sự kiện đó.
        if (!(error instanceof webhooks.PolarWebhookUnknownTypeError)) throw unreadable();
        if (error.eventType !== "dispute.created" && error.eventType !== "dispute.updated") return null;
      }
      const event = PolarEvent.safeParse(JSON.parse(body));
      if (!event.success) throw unreadable();
      return polarResource(event.data.type) ? event.data : null;
    },

    /** Sự kiện của Polar chứa đủ trạng thái và mốc sửa, nên đọc thẳng từ nội dung đã ký. */
    async resolve({ type, body }): Promise<Change[]> {
      const { data } = PolarEvent.parse(JSON.parse(body));
      switch (polarResource(type)) {
        case "order":
          return [{ resource: "order", value: PolarOrder.parse(data) }];
        case "subscription":
          return [{ resource: "subscription", value: PolarSubscription.parse(data) }];
        case "checkout":
          return [{ resource: "checkout", value: PolarCheckout.parse(data) }];
        case "refund":
          return [{ resource: "refund", value: PolarRefund.parse(data) }];
        case "dispute":
          return [{ resource: "dispute", value: PolarDispute.parse(data) }];
        default:
          return [];
      }
    },

    async fetch(resource, id) {
      const found = resource === "order" ? await client().orders.get(id) : await client().subscriptions.get(id);
      if (found.id !== id) throw new Error("Polar trả về mục khác với mục đã hỏi");
      return resource === "order"
        ? { resource, value: PolarOrder.parse(found) }
        : { resource, value: PolarSubscription.parse(found) };
    },

    async list(resource, page) {
      const query = { organization_id: organizationId, page, limit: PAGE_SIZE };
      // Riêng thuê bao, Polar không cho sắp theo ngày tạo.
      const result =
        resource === "subscriptions"
          ? await client().subscriptions.list({ ...query, sorting: ["-started_at"] })
          : await client()[resource].list({ ...query, sorting: ["-created_at"] });
      return { items: (result.items as Raw[]).map(toItem), last: page >= result.pagination.max_page };
    },

    async find(resource, ids) {
      if (resource === "refunds") {
        const { items } = await client().refunds.list({ id: ids, organization_id: organizationId, limit: PAGE_SIZE });
        return (items as Raw[]).filter(({ id }) => ids.includes(id)).map(toItem);
      }
      const items: Item[] = [];
      for (const id of ids) items.push(toItem((await client()[resource].get(id)) as Raw));
      return items;
    },

    async findSubscription(id) {
      const raw = await client().subscriptions.get(id);
      return { item: toItem(raw as Raw), value: PolarSubscription.parse(raw) };
    },

    wrap(resource, { data }) {
      const type = TYPE[resource];
      return { type, body: JSON.stringify({ type, timestamp: new Date().toISOString(), data }) };
    },

    async getCheckout(id) {
      return PolarCheckout.parse(await client().checkouts.get(id));
    },

    async createCheckout({ ref, user, productId, kind, units, minUnits, maxUnits, returnUrl, recheck }) {
      const body = {
        products: [productId],
        // Đơn trả về mang đúng mã này; lúc cấp quyền phải khớp với chủ phiên.
        external_customer_id: user.id,
        currency: "usd" as const,
        allow_discount_codes: false,
        allow_trial: false,
        metadata: { checkout_ref: ref },
        success_url: returnUrl,
        ...(kind === "topup" && { units: units ?? minUnits, min_units: minUnits, max_units: maxUnits }),
      };
      const created = await client()
        .checkouts.create({ ...body, customer_email: user.email })
        .catch(async (error: unknown) => {
          // Polar từ chối tên miền email không nhận được thư. Khách tự nhập email; tài khoản vẫn khớp theo mã.
          if (!(error instanceof PolarClientError && error.statusCode === 422)) throw error;
          await recheck();
          return client().checkouts.create(body);
        });
      const url = assertPolarUrl(created.url, environment);
      const checkout = PolarCheckout.parse(created);
      if (
        (created.external_customer_id != null && created.external_customer_id !== user.id) ||
        (created.product_id != null && created.product_id !== productId) ||
        (kind === "topup" && created.units != null && created.units !== body.units)
      )
        throw new Error("Polar trả về phiên không khớp yêu cầu");
      return { checkout, url };
    },

    async createPortal(customerId, returnUrl) {
      const created = await client().customerSessions.create({ customer_id: customerId, return_url: returnUrl });
      return assertPolarUrl(created.customer_portal_url, environment);
    },

    listProducts: () => listProducts(client(), organizationId),
    checkProducts: (ids, values) => checkProducts(client(), organizationId, ids, values),
  };
}

