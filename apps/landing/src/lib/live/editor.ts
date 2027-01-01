import { en, vi } from "./copy.ts";
import { constrain, duration, effects, initialCut, moveTitle, shotAt, shotLength, shots, stamp, type Cut } from "./model.ts";
import { renderFrame } from "./render.ts";
import { recordCut, recordingFormat } from "../record-cut.ts";

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (id: string) => el<HTMLButtonElement>("#" + id);
const params = new URLSearchParams(location.search);
const video = el<HTMLVideoElement>(".viewer video");
const canvas = el<HTMLCanvasElement>(".viewer canvas");
const frame = el(".frame");
const handle = el<HTMLButtonElement>(".handle");
const input = el<HTMLInputElement>("#title-input");
const seek = el<HTMLInputElement>("#seek");
const viewer = el(".viewer");
const theater = el<HTMLDialogElement>("#theater");
const save = el<HTMLDialogElement>("#save");
const warning = el(".warning");
const slider = el(".playhead");
const elapsed = el("#elapsed");
const layers = Array.from(document.querySelectorAll<HTMLButtonElement>(".title-row button"));
const clips = Array.from(document.querySelectorAll<HTMLElement>(".strip div"));
const stills = shots.map(({ file }, i) => {
  if (!i) return el<HTMLImageElement>(".poster");
  const img = new Image();
  img.src = `/reel/${file}.webp`;
  return img;
});
const before: Cut[] = [];
const after: Cut[] = [];
let copy = (params.get("lang") ?? navigator.language).startsWith("vi") ? vi : en;
let cut = initialCut(params);
let raw = false;
let time = 2;
let shot = 0;
let reply: keyof typeof en = "reply";
let request: keyof typeof en = "request";
let currentTitle: ReturnType<typeof renderFrame>;
let recording: AbortController | undefined;
let animation = 0;

function speed() {
  return !raw && cut.short ? 2 : 1;
}

function source() {
  if (!video.error && video.readyState >= 2 && !video.seeking && shotAt(video.currentTime) === shot) return video;
  const image = stills[shot]!;
  return image.naturalWidth ? image : undefined;
}

function paint() {
  const image = source();
  // Sau khi đã lấy đúng khung để lưu PNG, giữ ảnh đó cho tới lúc đóng hộp thoại.
  if (recording || !image || (save.open && !button("still").disabled)) return;
  const draft = input === document.activeElement && input.value.trim();
  const preview = draft && draft !== cut.titles[shot] ? { ...cut, titles: cut.titles.with(shot, draft) } : cut;
  currentTitle = renderFrame(canvas, image, shot, raw ? null : preview);
  canvas.hidden = false;
  if (save.open && result.hidden) refreshStill();
  stills[0]!.hidden = true;
  handle.hidden = !currentTitle;
  if (currentTitle) {
    const { x, y, width, height } = currentTitle;
    handle.style.left = x * 100 + "%";
    handle.style.top = y * 100 + "%";
    handle.style.width = (width + .03) * 100 + "%";
    handle.style.height = (height + .04) * 100 + "%";
  }
}

function syncShot() {
  layers.forEach((layer, i) => {
    const title = cut.titles[i]!;
    layer.querySelector("span")!.textContent = title;
    layer.setAttribute("aria-label", `${copy.rename} · ${copy.shot} ${i + 1} · ${title}`);
    if (i === shot) layer.setAttribute("aria-current", "true");
    else layer.removeAttribute("aria-current");
    clips[i]!.classList.toggle("active", i === shot);
  });
  const label = `${copy.shot} ${shot + 1}`;
  const title = cut.titles[shot]!;
  canvas.ariaLabel = raw ? label : label + " — " + title;
  handle.ariaLabel = title + ". " + copy.move;
  input.value = title;
  input.setCustomValidity("");
  el(".shot-name").textContent = label;
}

function showTime(t: number) {
  time = t;
  if (shotAt(t) !== shot) {
    shot = shotAt(t);
    syncShot();
  }
  seek.valueAsNumber = t / speed();
  slider.style.transform = `translateX(${100 * t / duration}cqw)`;
  elapsed.textContent = stamp(t / speed());
  paint();
}

function jump(t: number) {
  video.pause();
  if (!video.error) video.currentTime = t;
  showTime(t);
}

const prompts = {
  short: ["short", "long", "faster", "slower"],
  vertical: ["vertical", "wide", "cropped", "uncropped"],
  mono: ["mono", "color", "noir", "restored"],
} as const;

function update() {
  el("#request").textContent = copy[request];
  el("#reply").textContent = copy[reply];
  for (const effect of effects) {
    const node = el(`[data-effect="${effect}"]`);
    node.setAttribute("aria-pressed", String(cut[effect]));
    node.querySelector("span")!.textContent = copy[prompts[effect][cut[effect] ? 1 : 0]];
  }
  const vertical = !raw && cut.vertical;
  frame.classList.toggle("tall", vertical);
  button("before").setAttribute("aria-pressed", String(raw));
  button("after").setAttribute("aria-pressed", String(!raw));
  el(".title-row").classList.toggle("inactive", raw);
  button("ratio").textContent = vertical ? "9:16" : "16:9";
  button("ratio").title = vertical ? copy.wide : copy.vertical;
  button("undo").disabled = !before.length;
  button("redo").disabled = !after.length;
  button("reset").disabled = !before.length && !effects.some(key => cut[key]);
  video.playbackRate = speed();
  seek.max = String(duration / speed());
  el("#length").textContent = " / " + stamp(duration / speed());
  document.querySelectorAll(".ruler span").forEach((node, i) => {
    node.textContent = (duration * i / 8 / speed()) + "s";
  });
  syncShot();
  showTime(time);
}

function commit(next: Cut, message: keyof typeof en, prompt: keyof typeof en) {
  before.push(cut);
  if (before.length > 60) before.shift();
  after.length = 0;
  cut = next;
  raw = false;
  reply = message;
  request = prompt;
  update();
}

function historyStep(back: boolean) {
  const next = (back ? before : after).pop();
  if (!next) return;
  (back ? after : before).push(cut);
  cut = next;
  reply = back ? "undone" : "redone";
  request = back ? "undo" : "redo";
  raw = false;
  update();
}

button("undo").onclick = () => historyStep(true);
button("redo").onclick = () => historyStep(false);
button("reset").onclick = () => {
  commit(initialCut(), "reply", "request");
  jump(2);
};
for (const effect of effects) {
  el(`[data-effect="${effect}"]`).onclick = () => {
    const [on, off, enabled, disabled] = prompts[effect];
    const active = !cut[effect];
    commit({ ...cut, [effect]: active }, active ? enabled : disabled, active ? on : off);
  };
}
button("ratio").onclick = () => {
  if (raw && cut.vertical) button("after").click();
  else el('[data-effect="vertical"]').click();
};
button("before").onclick = () => { raw = true; update(); };
button("after").onclick = () => { raw = false; update(); };

function editTitle() {
  video.pause();
  if (theater.open) return theater.close("edit");
  if (raw) button("after").click();
  input.focus();
  input.select();
}
layers.forEach((layer, i) => {
  layer.onclick = () => {
    if (i !== shot) jump(i * shotLength + 2);
    editTitle();
  };
});
input.onfocus = () => {
  video.pause();
  if (raw) button("after").click();
};
input.oninput = () => {
  input.setCustomValidity(input.value.trim() ? "" : copy.empty);
  paint();
};
function applyTitle() {
  const title = input.value.trim();
  if (!title || title === cut.titles[shot]) return;
  commit({ ...cut, titles: cut.titles.with(shot, title) }, "changed", "rename");
}
input.onchange = applyTitle;
el<HTMLFormElement>("#rename").onsubmit = event => {
  event.preventDefault();
  applyTitle();
  if (matchMedia("(max-width: 54rem)").matches) {
    input.blur();
    viewer.scrollIntoView({block: "nearest"});
  }
};

// Chỉ ghi một thao tác hoàn tác cho mỗi lần kéo, kể cả trên màn hình cảm ứng.
handle.onpointerdown = event => {
  if (!currentTitle || !event.isPrimary || event.button !== 0) return;
  const origin = currentTitle;
  const start = cut;
  const bounds = canvas.getBoundingClientRect();
  video.pause();
  handle.setPointerCapture(event.pointerId);
  handle.onpointermove = next => {
    const dx = next.clientX - event.clientX;
    const dy = next.clientY - event.clientY;
    if (Math.hypot(dx, dy) < 3 && cut === start) return;
    const point = { x: origin.x + dx / bounds.width, y: origin.y + dy / bounds.height };
    cut = moveTitle(start, shot, constrain(point, origin.width));
    paint();
  };
  handle.onlostpointercapture = () => {
    handle.onpointermove = null;
    if (start === cut) return;
    const moved = cut;
    cut = start;
    commit(moved, "moved", "moveTitle");
  };
};
handle.onclick = event => { if (!event.detail) editTitle(); };
handle.ondblclick = editTitle;
handle.onkeydown = event => {
  if (!currentTitle || !event.key.startsWith("Arrow")) return;
  event.preventDefault();
  video.pause();
  const delta = event.shiftKey ? .05 : .01;
  const { x, y, width } = currentTitle;
  const point = {
    x: x + (event.key === "ArrowLeft" ? -delta : event.key === "ArrowRight" ? delta : 0),
    y: y + (event.key === "ArrowUp" ? -delta : event.key === "ArrowDown" ? delta : 0),
  };
  commit(moveTitle(cut, shot, constrain(point, width)), "moved", "moveTitle");
};

function showWarning(message?: string) {
  warning.hidden = !message;
  warning.querySelector("span")!.textContent = message ?? "";
  button("retry").hidden = message === copy.load;
}

function syncPlay() {
  const playing = !video.paused && !recording;
  button("play").ariaLabel = playing ? copy.pause : copy.play;
  button("play").classList.toggle("playing", playing);
  button("play").disabled = !!video.error;
}

function tick() {
  if (recording) return;
  if (time !== video.currentTime) showTime(video.currentTime);
  if (!video.paused) animation = videoFrames ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
}

const videoFrames = typeof video.requestVideoFrameCallback === "function";
video.onplay = video.onpause = () => {
  if (videoFrames) video.cancelVideoFrameCallback(animation);
  else cancelAnimationFrame(animation);
  if (recording) return;
  syncPlay();
  tick();
};
video.onseeked = video.onloadeddata = () => { if (!recording) paint(); };
video.onwaiting = () => { if (!recording) showWarning(copy.load); };
video.oncanplay = () => showWarning();
video.onerror = () => {
  syncPlay();
  showWarning(copy.unavailable);
  paint();
};
button("retry").onclick = () => {
  showWarning(copy.load);
  video.load();
  video.currentTime = time;
  video.playbackRate = speed();
  syncPlay();
};
button("play").onclick = () => {
  if (!video.paused) return video.pause();
  if (video.ended || time >= duration) jump(0);
  void video.play().catch((error: DOMException) => {
    if (error.name !== "AbortError") showWarning(video.error ? copy.unavailable : copy.playbackError);
  });
};
button("previous").onclick = () => jump(((shot + shots.length - 1) % shots.length) * shotLength);
button("next").onclick = () => jump(((shot + 1) % shots.length) * shotLength);
seek.oninput = () => jump(seek.valueAsNumber * speed());
canvas.onclick = () => button("play").click();

button("expand").onclick = () => {
  if (theater.open) return theater.close();
  theater.returnValue = "";
  theater.append(viewer);
  theater.showModal();
  button("expand").ariaLabel = copy.shrink;
  button("expand").focus();
};
theater.onclose = () => {
  el(".timeline-pane").before(viewer);
  button("expand").ariaLabel = copy.expand;
  if (theater.returnValue === "edit") editTitle();
  else button("expand").focus({ preventScroll: true });
};

document.addEventListener("keydown", event => {
  if (save.open || event.target === input || event.defaultPrevented) return;
  if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    button("play").click();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
    event.preventDefault();
    historyStep(!event.shiftKey);
  }
});

// Trong khi xuất, khóa bản dựng và tạm dùng trình phát hiện tại để khỏi tải phim lần hai.
const output = el<HTMLCanvasElement>("#save canvas");
const progress = el<HTMLProgressElement>("progress");
const result = el<HTMLAnchorElement>("#result");
const format = recordingFormat();
const message = el("#message");

function refreshStill() {
  // Giữ nguyên khung đang xem khi hủy, kể cả khi video còn đang tua về vị trí cũ.
  output.width = canvas.width;
  output.height = canvas.height;
  output.getContext("2d")!.drawImage(canvas, 0, 0);
  const waiting = !!canvas.hidden || (!video.error && video.seeking && !recording);
  button("still").disabled = button("render").disabled = waiting;
}

function saveOptions() {
  refreshStill();
  const canRecord = !!format && !video.error;
  button("render").hidden = !canRecord;
  button("render").textContent = `${copy.saveVideo} (${format?.toUpperCase()})`;
  button("still").hidden = false;
  button("cancel").hidden = true;
  progress.hidden = true;
  message.textContent = canRecord ? "" : copy.videoOnly;
}

button("export").onclick = () => {
  video.pause();
  if (raw) button("after").click();
  if (video.readyState >= 2 && !video.error) showTime(video.currentTime);
  saveOptions();
  save.showModal();
};
button("still").onclick = () => {
  const link = document.createElement("a");
  link.href = output.toDataURL("image/png");
  link.download = "emotion-studio.png";
  link.click();
};
button("render").onclick = async () => {
  if (recording || !format) return;
  const controller = new AbortController();
  recording = controller;
  const resume = time;
  progress.hidden = false;
  progress.value = 0;
  message.textContent = copy.rendering;
  button("render").hidden = true;
  button("still").hidden = true;
  button("cancel").hidden = false;
  button("cancel").focus();
  try {
    const blob = await recordCut({
      video, canvas: output, rate: speed(), signal: controller.signal,
      paint: () => renderFrame(output, video, shotAt(video.currentTime), cut),
      onProgress: value => { progress.value = value; },
    });
    if (controller.signal.aborted || !save.open) return;
    result.href = URL.createObjectURL(blob);
    result.download = "emotion-studio." + format;
    result.textContent = `${copy.ready} (${format.toUpperCase()})`;
    result.hidden = false;
    result.focus();
    message.textContent = "";
  } catch {
    if (save.open) {
      saveOptions();
      message.textContent = controller.signal.aborted && !document.hidden ? "" : copy.error;
      button("render").focus();
    }
  } finally {
    progress.hidden = true;
    button("cancel").hidden = true;
    recording = undefined;
    jump(resume);
    syncPlay();
  }
};
button("cancel").onclick = () => recording?.abort();
save.onclose = () => {
  recording?.abort();
  if (result.hasAttribute("href")) URL.revokeObjectURL(result.href);
  result.removeAttribute("href");
  result.hidden = true;
};
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  recording?.abort();
  video.pause();
});

function translate() {
  const vietnamese = copy === vi;
  document.documentElement.lang = vietnamese ? "vi" : "en";
  el("footer").lang = "en";
  button("language").ariaLabel = vietnamese ? "English" : "Tiếng Việt";
  button("language").querySelector("span")!.textContent = vietnamese ? "EN" : "VI";
  document.querySelectorAll<HTMLElement>("[data-copy]").forEach(node => {
    node.textContent = copy[node.dataset.copy as keyof typeof en];
  });
  document.querySelectorAll<HTMLElement>("[data-label]").forEach(node => {
    node.title = node.ariaLabel = copy[node.dataset.label as keyof typeof en];
  });
  button("expand").ariaLabel = copy.expand;
  if (video.error) showWarning(copy.unavailable);
  syncPlay();
  update();
}
button("language").onclick = () => {
  copy = copy === en ? vi : en;
  const url = new URL(location.href);
  url.searchParams.set("lang", copy === vi ? "vi" : "en");
  history.replaceState(null, "", url);
  translate();
};
for (const image of stills) image.onload = paint;
void document.fonts.ready.then(paint);
jump(time);
translate();
