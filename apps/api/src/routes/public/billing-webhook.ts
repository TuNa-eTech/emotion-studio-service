import { BillingProvider } from "@app-hub/contracts";
import { AppError } from "../../lib/errors.ts";
import { createRouter } from "../../lib/http.ts";
import { processEvent, receiveWebhook } from "../../services/billing/inbox.ts";

const MAX_BYTES = 1024 * 1024;

/** Đọc nguyên văn, vì chữ ký tính trên đúng chuỗi byte cổng gửi. Dừng ngay khi quá lớn. */
async function readBody(request: Request): Promise<string> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new AppError("bad_request", "Nội dung quá lớn");
    chunks.push(chunk);
  }
  try {
    // Giữ cả BOM và từ chối UTF-8 lỗi để không chuẩn hóa dữ liệu trước khi xác minh chữ ký.
    const bytes = await new Blob(chunks).arrayBuffer();
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new AppError("bad_request", "Nội dung không phải UTF-8");
  }
}

/** Các cổng thanh toán gọi vào đây, mỗi cổng một địa chỉ. Không cần đăng nhập; chữ ký là thứ duy nhất chứng minh người gửi. */
export const billingWebhookRoutes = createRouter();

for (const provider of BillingProvider.options) {
  billingWebhookRoutes.post(`/webhooks/${provider}`, async (c) => {
    const id = await receiveWebhook(c.env, c.var.db, provider, c.req.raw.headers, await readBody(c.req.raw));
    // Đã lưu xong thì trả lời ngay. Phần xử lý hỏng giữa chừng thì lượt quét định kỳ làm tiếp.
    if (id) c.executionCtx.waitUntil(processEvent(c.env, c.var.db, id).catch(() => undefined));
    return c.body(null, 202);
  });
}
