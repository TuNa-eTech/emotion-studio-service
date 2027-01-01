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

export async function recordCut({ video, canvas, rate, paint, signal, onProgress }: {
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  rate: number;
  paint: () => void;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}): Promise<Blob> {
  signal.throwIfAborted();
  const mimeType = supportedType();
  if (!mimeType) throw new Error("Trình duyệt không hỗ trợ ghi video");

  const loop = video.loop;
  const stream = canvas.captureStream(24);
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let recorder: MediaRecorder | undefined;
  let frame = 0;
  let timeout = 0;
  try {
    const writer = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 5_000_000 });
    recorder = writer;
    const chunks: Blob[] = [];
    return await new Promise<Blob>((resolve, reject) => {
      const fail = () => reject(new Error("Không thể ghi hết video mẫu"));
      timeout = window.setTimeout(fail, 45_000);
      signal.addEventListener("abort", () => reject(signal.reason), options);
      video.addEventListener("error", fail, options);
      writer.addEventListener("error", fail, options);
      writer.addEventListener("dataavailable", event => {
        if (event.data.size) chunks.push(event.data);
      }, options);
      writer.addEventListener("stop", () => {
        if (!video.ended || !chunks.length) return fail();
        resolve(new Blob(chunks, { type: mimeType.split(";")[0] }));
      }, options);

      function draw() {
        try {
          paint();
          onProgress(video.currentTime / video.duration);
          if (video.ended) writer.stop();
          else frame = requestAnimationFrame(draw);
        } catch (error) {
          reject(error);
        }
      }

      // Gọi play ngay trong thao tác của người dùng, chỉ ghi khi đã có hình.
      video.pause();
      video.loop = false;
      video.playbackRate = rate;
      video.currentTime = 0;
      video.play().then(() => {
        if (listeners.signal.aborted) return;
        writer.start();
        draw();
      }).catch(reject);
    });
  } finally {
    listeners.abort();
    clearTimeout(timeout);
    cancelAnimationFrame(frame);
    video.pause();
    video.loop = loop;
    if (recorder && recorder.state !== "inactive") recorder.stop();
    for (const track of stream.getTracks()) track.stop();
  }
}
