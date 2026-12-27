import { type CheckTrial, isVisual, type RunTrial, TRIAL_IMAGE_BYTES, type TrialFile, type TrialResult } from "@app-hub/contracts";
import { inspectImage, inspectObject, InvalidMedia } from "../ai/media-metadata.ts";
import { type MediaSelection, parseMedia, supportsMedia } from "../ai/media-options.ts";
import { type Delivery, type InputFile, type MediaProvider, ProviderFault, type Receipt } from "../ai/media-provider.ts";
import { mediaProvider } from "../ai/media-registry.ts";
import { recorder } from "../ai/trial-probe.ts";
import type { Db } from "../db/client.ts";
import { studioAudit } from "../db/schema/index.ts";
import { AppError, notFound } from "../lib/errors.ts";
import { loadCredential, requireConnection } from "./connections.ts";
import { verify, writeStream } from "./media-delivery.ts";

const PREFIX = "ai-private/trials/";
const KEEP_MS = 24 * 3_600_000;
const keyOf = (appId: string, id: string, index: number) => `${PREFIX}${appId}/${id}/${index}`;

const reasons: Record<number, string> = {
  401: "Nhà cung cấp từ chối khóa API.",
  402: "Tài khoản nhà cung cấp hết tiền.",
  403: "Khóa này chưa đăng ký model, hoặc không có quyền dùng.",
  404: "Không có đường dẫn hoặc tên model này. Kiểm tra tên, hoặc thử cách gọi khác.",
  429: "Nhà cung cấp đang giới hạn số yêu cầu. Thử lại sau.",
};
function explain(error: unknown, status: number | null) {
  if (error instanceof ProviderFault && error.kind === "unsubmitted")
    return "Lựa chọn này không hợp với cách gọi, nên chưa gửi gì.";
  if (status === null) return "Không nhận được phản hồi. Yêu cầu có thể vẫn chạy và bị tính phí ở nhà cung cấp.";
  if (reasons[status]) return reasons[status];
  if (status >= 500) return "Nhà cung cấp gặp lỗi. Thử lại sau.";
  if (status >= 400) return "Model không nhận yêu cầu này. Thử đổi cách ghi kích thước, tắt gửi chất lượng hoặc đổi cách gọi.";
  if (status >= 300) return "Nhà cung cấp chuyển hướng sang địa chỉ khác, nên đã dừng để không lộ khóa.";
  return "Có phản hồi nhưng không lấy được tệp kết quả. Xem phần phản hồi bên dưới, rồi thử cách gọi khác.";
}

async function sample(input: RunTrial): Promise<{ request: RunTrial["request"]; files: InputFile[] }> {
  const { request, image } = input;
  const edit = request.capability === "image.edit.v1";
  if (!isVisual(request)) return { request, files: [] };
  if (request.input.assets?.length || (request.input.count ?? 1) !== 1 || edit !== !!image)
    throw new AppError("bad_request", edit ? "Chọn một ảnh để thử sửa" : "Chỉ chạy thử một kết quả, không kèm tệp");
  if (!image) return { request, files: [] };
  const bytes = Uint8Array.fromBase64(image);
  let info;
  try {
    if (bytes.length > TRIAL_IMAGE_BYTES) throw new InvalidMedia();
    info = inspectImage(bytes);
  } catch {
    throw new AppError("bad_request", "Ảnh thử cần là PNG hoặc JPEG, tối đa 4 MB");
  }
  const assetId = crypto.randomUUID();
  const file: InputFile = {
    ...info,
    assetId,
    role: "reference",
    mimeType: info.codec === "png" ? "image/png" : "image/jpeg",
    sizeBytes: bytes.length,
    expiresAt: new Date().toISOString(),
    bytes,
  };
  return { request: { ...request, input: { ...request.input, assets: [{ role: "reference", assetId }] } }, files: [file] };
}

async function open(env: Env, db: Db, appId: string, input: CheckTrial | RunTrial) {
  const { providerAccountId, model, mapping } = input;
  const account = await requireConnection(env, db, appId, providerAccountId);
  const { provider } = account;
  const apiKey = await loadCredential(env, db, { appId, providerAccountId, provider });
  const probe = recorder(apiKey);
  const context = { provider, providerAccountId, model, apiKey, baseUrl: account.baseUrl, mapping };
  return { account, probe, adapter: mediaProvider(env, context, probe.record) };
}

/** Lưu tệp rồi kiểm tra như kết quả của người dùng, để qua chạy thử nghĩa là app nhận được. */
async function keep(env: Env, appId: string, id: string, selection: MediaSelection, deliveries: Delivery[]) {
  const kind = parseMedia(selection.request).kind;
  const files: TrialFile[] = [];
  let problem: string | null = null;
  for (const [index, delivery] of deliveries.entries()) {
    const key = keyOf(appId, id, index);
    if (!delivery.mimeType.startsWith(kind + "/")) throw new InvalidMedia();
    await writeStream(env.FILES, key, delivery);
    const { metadata, sizeBytes } = await inspectObject(env.FILES, key, delivery.mimeType, 90_000);
    const { width, height, durationMs } = metadata;
    files.push({ index, mimeType: delivery.mimeType, sizeBytes, width, height, durationMs });
    try {
      verify(selection, metadata, null);
    } catch {
      problem = "Tệp trả về khác kích thước hoặc thời lượng đã yêu cầu, nên app sẽ không nhận. Sửa cách gọi cho khớp.";
    }
  }
  return { files, problem };
}

async function finish(
  env: Env,
  appId: string,
  id: string,
  selection: MediaSelection,
  { probe, adapter }: Pick<Awaited<ReturnType<typeof open>>, "probe" | "adapter">,
  ask: (adapter: MediaProvider) => Promise<Receipt>,
): Promise<TrialResult> {
  const result = { id, externalId: null as string | null, files: [] as TrialFile[] };
  try {
    const receipt = await ask(adapter);
    result.externalId = receipt.externalId ?? null;
    if (receipt.status === "waiting") return { ...result, ...probe.seen, status: "waiting", problem: null };
    if (receipt.status === "failed")
      return { ...result, ...probe.seen, status: "failed", problem: "Nhà cung cấp báo tạo không thành công." };
    const seen = { ...probe.seen };
    const deliveries = receipt.files ?? (result.externalId ? await adapter.fetch(result.externalId) : []);
    if (!deliveries.length) throw new InvalidMedia();
    try {
      const { files, problem } = await keep(env, appId, id, selection, deliveries);
      return { ...result, ...seen, files, problem, status: problem ? "failed" : "passed" };
    } catch (error) {
      if (!(error instanceof InvalidMedia)) throw error;
      const problem = "Đã nhận tệp nhưng định dạng chưa hỗ trợ. App nhận PNG, JPEG, MP4 H.264 và WAV PCM.";
      return { ...result, ...seen, status: "failed", problem };
    }
  } catch (error) {
    if (error instanceof ProviderFault) result.externalId ??= error.externalId ?? null;
    return { ...result, ...probe.seen, status: "failed", problem: explain(error, probe.seen.httpStatus) };
  }
}

/** Gọi thật và có thể tính phí, nên ghi nhật ký trước khi gửi. Không đi qua ví hay ngân sách ngày của app. */
export async function runTrial(env: Env, db: Db, appId: string, actor: string, input: RunTrial) {
  const { model, mapping, reason } = input;
  const { request, files } = await sample(input);
  const opened = await open(env, db, appId, input);
  const selection: MediaSelection = { provider: opened.account.provider, model, mapping, request };
  if (!supportsMedia(selection)) throw new AppError("unsupported_options", "Lựa chọn này không hợp với cách gọi đã chọn");
  const id = crypto.randomUUID();
  const subject = [opened.account.label, model, request.capability, id].join(" / ");
  await db.insert(studioAudit).values({ appId, actor, reason, action: "model.trial", subject });
  return finish(env, appId, id, selection, opened, (adapter) => adapter.submit(request, files));
}

export async function checkTrial(env: Env, db: Db, appId: string, id: string, input: CheckTrial) {
  const { model, mapping, request, externalId } = input;
  if (!request.capability.startsWith("video.")) throw new AppError("invalid_state", "Chỉ video cần tra lại");
  const opened = await open(env, db, appId, input);
  const selection: MediaSelection = { provider: opened.account.provider, model, mapping, request };
  const result = await finish(env, appId, id, selection, opened, (adapter) => adapter.poll(externalId));
  // Tra cứu lỗi không có nghĩa video hỏng. Giữ mã để hỏi lại, không phải trả tiền lần nữa.
  return { ...result, externalId };
}

export async function trialFile(env: Env, appId: string, id: string, index: number) {
  const object = await env.FILES.get(keyOf(appId, id, index));
  if (!object) throw notFound("tệp chạy thử");
  return new Response(object.body, {
    headers: {
      "Content-Length": String(object.size),
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

/** Tệp thử không gắn với job nào nên dọn theo tuổi. */
export async function sweepTrials(env: Env, now = Date.now()) {
  const { objects } = await env.FILES.list({ prefix: PREFIX, limit: 1000 });
  const old = objects.filter((o) => o.uploaded.getTime() < now - KEEP_MS).map((o) => o.key);
  if (old.length) await env.FILES.delete(old);
}
