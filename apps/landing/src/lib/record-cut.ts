import { CutPlayer, type Segment } from "./live/player.ts";

function supportedType() {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported ||
    typeof HTMLCanvasElement === "undefined" || !HTMLCanvasElement.prototype.captureStream) return;
  return ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp8", "video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type));
}

export function recordingFormat(): "mp4" | "webm" | null {
  const type = supportedType();
  return type ? (type.startsWith("video/mp4") ? "mp4" : "webm") : null;
}

export async function recordCut({ segments, canvas, paint, signal, onProgress }: {
  segments: Segment[];
  canvas: HTMLCanvasElement;
  paint: (segment: Segment) => void;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}): Promise<Blob> {
  signal.throwIfAborted();
  const mimeType = supportedType();
  if (!mimeType) throw new Error("Trình duyệt không hỗ trợ ghi video");

  const stream = canvas.captureStream(24);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let recorder: MediaRecorder | undefined;
  let player: CutPlayer | undefined;
  let timeout = 0;
  try {
    const writer = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
    recorder = writer;
    const chunks: Blob[] = [];
    return await new Promise<Blob>((resolve, reject) => {
      const fail = () => reject(new Error("Không thể ghi hết video mẫu"));

      signal.addEventListener("abort", () => reject(signal.reason), options);
      writer.addEventListener("error", fail, options);
      writer.addEventListener("dataavailable", event => {
        if (event.data.size) chunks.push(event.data);
      }, options);
      writer.addEventListener("stop", () => {
        if (player?.playing || !chunks.length) return fail();
        resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
      }, options);

      const cut = new CutPlayer({
        onFrame: (segment, time) => {
          const { source } = segment;
          if (!cut.playing) return;
          if (source instanceof HTMLVideoElement ? source.seeking || source.readyState < 2 : !source.naturalWidth) return;
          try {
            if (writer.state === "inactive") writer.start();
            paint(segment);
            onProgress(time / cut.duration);
          } catch (error) {
            reject(error);
          }
        },
        onChange: () => {
          if (cut.playing || listeners.signal.aborted) return;
          if (cut.time < cut.duration || writer.state === "inactive") return fail();
          onProgress(1);
          writer.stop();
        },
        onError: fail,
      });
      player = cut;
      cut.setSegments(segments);
      if (!cut.duration) return fail();
      timeout = window.setTimeout(fail, cut.duration * 1000 + 25_000);
      cut.play();
    });
  } finally {
    listeners.abort();
    clearTimeout(timeout);
    player?.destroy();
    if (recorder && recorder.state !== "inactive") recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  }
}
