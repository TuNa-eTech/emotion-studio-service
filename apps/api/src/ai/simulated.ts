import type { AiProvider } from "./provider.ts";
import { countUnits } from "./pricing.ts";

const SAMPLE_RATE = 8000;

/** Một giây tiếng "tút" dạng WAV 16-bit mono, để app có file thật mà phát thử. */
function beep(): Uint8Array {
  const bytes = new Uint8Array(44 + SAMPLE_RATE * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  ascii(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // một kênh
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, SAMPLE_RATE * 2, true);
  for (let i = 0; i < SAMPLE_RATE; i++) {
    view.setInt16(44 + i * 2, Math.sin((i * 440 * 2 * Math.PI) / SAMPLE_RATE) * 6000, true);
  }
  return bytes;
}

/** Không gọi ra ngoài và không tốn tiền. Dùng khi phát triển, không có trên production. */
export const simulated: AiProvider = {
  generate: async (request) => ({
    body: beep(),
    contentType: "audio/wav",
    units: countUnits(request),
    requestId: `simulated-${crypto.randomUUID()}`,
  }),
};
