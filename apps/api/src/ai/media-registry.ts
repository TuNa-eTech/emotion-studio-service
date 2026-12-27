import { simulated } from "./simulated.ts";
import { httpProvider, type MediaProvider, type ProviderContext, ProviderFault } from "./media-provider.ts";
import { parseMedia } from "./media-options.ts";
import samples from "./media-samples.json";

// Ảnh 1x1 và video màu đơn sắc 720p 5 giây từ FFmpeg, chỉ cho thử cục bộ.
// Không dùng mẫu thay cho dịch vụ gặp lỗi.
const fixture: MediaProvider = {
  async submit(request) {
    const input = parseMedia(request);
    const externalId = "local-" + crypto.randomUUID();
    if (input.kind === "image") {
      const bytes = Uint8Array.fromBase64(samples.png);
      return {
        externalId,
        status: "complete",
        actualMicros: 0,
        files: Array.from({ length: input.count }, () => ({ mimeType: "image/png", body: new Blob([bytes]).stream() })),
      };
    }
    if (input.kind === "audio") {
      const sample = await simulated.generate(
        {
          capability: "speech.generate.v1",
          input: { text: input.text, voice: input.voice },
        },
        AbortSignal.timeout(1000),
      );
      const body = new Response(sample.body).body!;
      return { externalId, status: "complete", actualMicros: 0, files: [{ mimeType: "audio/wav", body }] };
    }
    return { externalId, status: "waiting" };
  },
  async poll(externalId) {
    return { externalId, status: "complete", actualMicros: 0 };
  },
  async fetch() {
    return [{ mimeType: "video/mp4", body: new Blob([Uint8Array.fromBase64(samples.video)]).stream() }];
  },
};

export function mediaProvider(env: Env, context: ProviderContext, transport?: typeof fetch) {
  if (context.provider !== "simulated") return httpProvider(context, transport);
  if (env.ENVIRONMENT === "production" || env.ENVIRONMENT === "staging") throw new ProviderFault("unsubmitted");
  return fixture;
}
