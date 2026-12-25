import type { AiCapability, AiRequest } from "@app-hub/contracts";

export type ProviderId = "simulated";

interface Price {
  provider: ProviderId;
  /** Số credit cho 1000 đơn vị. Đơn vị là ký tự với giọng nói, mili giây với âm thanh và nhạc. */
  creditsPer1000: number;
}

// TODO: đây là giá tạm. Đặt lại theo giá vốn của nhà cung cấp trước khi bán.
const PRICES: Record<AiCapability, Price> = {
  "speech.generate.v1": { provider: "simulated", creditsPer1000: 1000 },
  "dialogue.generate.v1": { provider: "simulated", creditsPer1000: 1000 },
  "sound.generate.v1": { provider: "simulated", creditsPer1000: 100 },
  "music.generate.v1": { provider: "simulated", creditsPer1000: 50 },
};

export function countUnits(request: AiRequest): number {
  switch (request.capability) {
    case "speech.generate.v1":
      return request.input.text.length;
    case "dialogue.generate.v1":
      return request.input.turns.reduce((sum, turn) => sum + turn.text.length, 0);
    case "sound.generate.v1":
    case "music.generate.v1":
      return request.input.durationMs;
  }
}

/** Làm tròn lên, nên yêu cầu nhỏ nhất vẫn tốn ít nhất 1 credit. */
export const creditsFor = (units: number, creditsPer1000: number) => Math.ceil((units * creditsPer1000) / 1000);

export const priceOf = (request: AiRequest): Price => PRICES[request.capability];
