import { constrain, shots, type Cut } from "./model.ts";

type Source = HTMLVideoElement | HTMLImageElement;

// Cả bản xem trước và tệp xuất đều dùng đúng một phép cắt, tô màu và đặt chữ.
export function renderFrame(canvas: HTMLCanvasElement, source: Source, shot: number, cut: Cut, raw = false) {
  const tall = !raw && cut.vertical;
  const clip = cut.clips[shot]!;
  const width = tall ? 720 : 1280;
  const height = tall ? 1280 : 720;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const [w, h] = source instanceof HTMLVideoElement
    ? [source.videoWidth, source.videoHeight] : [source.naturalWidth, source.naturalHeight];
  const cropW = Math.min(w, h * width / height);
  const cropH = Math.min(h, w * height / width);
  const focus = shots[clip.media]?.focus ?? .5;
  ctx.save();
  if (!raw && cut.mono) ctx.filter = "grayscale(1) contrast(1.18)";
  ctx.drawImage(source, (w - cropW) * focus, (h - cropH) / 2, cropW, cropH, 0, 0, width, height);
  ctx.restore();
  // Safari cũ chưa hỗ trợ thuộc tính filter của Canvas.
  if (!raw && cut.mono && !("filter" in CanvasRenderingContext2D.prototype)) {
    const pixels = ctx.getImageData(0, 0, width, height);
    const p = pixels.data;
    for (let i = 0; i < p.length; i += 4) {
      const grey = p[i]! * .2126 + p[i + 1]! * .7152 + p[i + 2]! * .0722;
      p[i] = p[i + 1] = p[i + 2] = (grey - 128) * 1.18 + 128;
    }
    ctx.putImageData(pixels, 0, 0);
  }
  if (raw || !cut.showTitles) return;

  const text = clip.style === "cinema" ? clip.title.toUpperCase() : clip.title;
  const maxWidth = width * (tall ? .85 : .47);
  let size = width * (tall ? .132 : .077);
  ctx.save();
  function setType() {
    ctx.font = clip.style === "serif" ? `italic ${size}px Georgia, serif`
      : `${clip.style === "cinema" ? 540 : 720} ${size}px "Inter Variable", sans-serif`;
    ctx.letterSpacing = clip.style === "cinema" ? size * .18 + "px" : "0px";
  }
  setType();
  size *= Math.min(1, maxWidth / Math.max(1, ctx.measureText(text).width));
  setType();
  const span = Math.min(maxWidth, ctx.measureText(text).width);
  const pos = constrain(tall ? clip.portrait : clip.wide, span / width);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#fffaf3";
  ctx.shadowColor = "rgba(4, 7, 14, .8)";
  ctx.shadowOffsetY = 3;
  ctx.shadowBlur = 16;
  if (clip.style === "label") {
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = "#56d3c1";
    ctx.fillRect(pos.x * width - span / 2 - size * .2, pos.y * height - size * .65, span + size * .4, size * 1.22);
    ctx.fillStyle = "#161412";
  }
  ctx.fillText(text, pos.x * width, pos.y * height, maxWidth);
  ctx.restore();
  return { ...pos, width: span / width, height: size / height };
}
