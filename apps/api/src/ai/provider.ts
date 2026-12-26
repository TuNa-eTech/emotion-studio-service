import type { AudioRequest } from "@app-hub/contracts";

export interface AiOutput {
  body: Uint8Array;
  contentType: string;
  /** Lượng dùng thật do nhà cung cấp báo, cùng đơn vị với bảng giá. */
  units: number;
  requestId: string;
}

export interface AiProvider {
  /**
   * Gọi nhà cung cấp đúng một lần, không tự thử lại.
   * Chỉ ném `ProviderRejected` khi chắc chắn chưa bị tính tiền; mọi lỗi khác được coi là chưa rõ.
   */
  generate(request: AudioRequest, signal: AbortSignal): Promise<AiOutput>;
}

/** Nhà cung cấp từ chối trước khi xử lý (sai đầu vào, hết hạn mức...), nên hoàn credit được ngay. */
export class ProviderRejected extends Error {}
