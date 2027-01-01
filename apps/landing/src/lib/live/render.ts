import { constrain, shots, type Cut } from "./model.ts";

type Source = HTMLVideoElement | HTMLImageElement;

// Cả bản xem trước và tệp xuất đều dùng đúng một phép cắt, tô màu và đặt chữ.
export function renderFrame(canvas: HTMLCanvasElement, source: Source, shot: number, cut: Cut | null) {
  const tall = !!cut?.vertical;
  const width = tall ? 720 : 1280;
  const height = tall ? 1280 : 720;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const [w, h] = source instanceof HTMLVideoElement
    ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
  const crop = tall ? h * 9 / 16 : w;
  ctx.save();
  if (cut?.mono) ctx.filter = "grayscale(1) contrast(1.18)";
  ctx.drawImage(source, (w - crop) * shots[shot]!.focus, 0, crop, h, 0, 0, width, height);
  ctx.restore();
  // Safari cũ chưa hỗ trợ thuộc tính filter của Canvas.
  if (cut?.mono && !("filter" in CanvasRenderingContext2D.prototype)) {
    const pixels = ctx.getImageData(0, 0, width, height);
    const p = pixels.data;
    for (let i = 0; i < p.length; i += 4) {
      const grey = p[i]! * .2126 + p[i + 1]! * .7152 + p[i + 2]! * .0722;
      p[i] = p[i + 1] = p[i + 2] = (grey - 128) * 1.18 + 128;
    }
    ctx.putImageData(pixels, 0, 0);
  }
  if (!cut) return;

  const text = cut.titles[shot]!.toUpperCase();
  const maxWidth = width * (tall ? .85 : .47);
  let size = width * (tall ? .132 : .077);
  ctx.save();
  function setType() {
    ctx.font = `540 ${size}px "Inter Variable", sans-serif`;
    ctx.letterSpacing = size * .18 + "px";
  }
  setType();
  size *= Math.min(1, maxWidth / Math.max(1, ctx.measureText(text).width));
  setType();
  const span = Math.min(maxWidth, ctx.measureText(text).width);
  const pos = constrain((tall ? cut.portrait : cut.wide)[shot]!, span / width);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fffaf3";
  ctx.shadowColor = "rgba(4, 7, 14, .8)";
  ctx.shadowOffsetY = 3;
  ctx.shadowBlur = 16;
  ctx.fillText(text, pos.x * width, pos.y * height, maxWidth);
  ctx.restore();
  return { ...pos, width: span / width, height: size / height };
}
