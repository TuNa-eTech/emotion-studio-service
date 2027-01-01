type Source = HTMLVideoElement | HTMLImageElement;

function ready(source: Source, event: string) {
  return new Promise<void>((resolve, reject) => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    function finish(error: boolean) {
      clearTimeout(timer);
      listeners.abort();
      if (error) reject(new Error("Trình duyệt không đọc được tệp này."));
      else resolve();
    }
    const timer = window.setTimeout(() => finish(true), 15000);
    source.addEventListener(event, () => finish(false), options);
    source.addEventListener("error", () => finish(true), options);
  });
}

export async function openMedia(file: File) {
  const type = file.type.toLowerCase();
  const video = type.startsWith("video/") || /\.(mp4|m4v|webm|mov|ogv)$/i.test(file.name);
  const image = /^image\/(png|jpeg|webp|gif|avif|bmp|heic|heif)$/.test(type)
    || /\.(png|jpe?g|webp|gif|avif|bmp|heic|heif)$/i.test(file.name);
  if (!file.size || (!video && !image) || type.includes("svg") || /\.svgz?$/i.test(file.name)) {
    throw new Error("Hãy chọn ảnh hoặc video, ví dụ JPG, PNG hoặc MP4.");
  }

  const source = video ? document.createElement("video") : new Image();
  const url = URL.createObjectURL(file);
  function dispose() {
    if (source instanceof HTMLVideoElement) source.pause();
    source.removeAttribute("src");
    if (source instanceof HTMLVideoElement) source.load();
    URL.revokeObjectURL(url);
  }

  try {
    if (source instanceof HTMLVideoElement) {
      source.muted = true;
      source.playsInline = true;
      source.preload = "auto";
    }
    const loaded = ready(source, video ? "loadeddata" : "load");
    source.src = url;
    await loaded;

    // Một số tệp WebM ghi trong trình duyệt chỉ có thời lượng sau khi tua đến cuối.
    if (source instanceof HTMLVideoElement && source.duration === Infinity) {
      for (const time of [Number.MAX_SAFE_INTEGER, 0]) {
        const seeked = ready(source, "seeked");
        source.currentTime = time;
        await seeked;
      }
    }
    const [width, height, duration] = source instanceof HTMLVideoElement
      ? [source.videoWidth, source.videoHeight, source.duration]
      : [source.naturalWidth, source.naturalHeight, 5];
    if (!width || !height || !Number.isFinite(duration) || duration <= 0) {
      throw new Error("Không đọc được hình ảnh hoặc thời lượng của tệp.");
    }
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 320 / width, 180 / height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
    const thumbnail = canvas.toDataURL("image/jpeg", .8);
    return { source, thumbnail, duration, name: file.name, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
