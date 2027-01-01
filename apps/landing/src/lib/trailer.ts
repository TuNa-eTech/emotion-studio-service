const studio = document.querySelector<HTMLElement>("#agents")!;
const cut = studio.querySelector<HTMLElement>(".cut")!;
const video = cut.querySelector("video")!;
const toggle = cut.querySelector<HTMLButtonElement>(".toggle-cut")!;
const seek = cut.querySelector("input")!;
const elapsed = cut.querySelector<HTMLElement>(".time")!;
const duration = cut.querySelector<HTMLElement>(".duration")!;
const ratio = cut.querySelector<HTMLElement>(".ratio")!;
const conversation = studio.querySelector<HTMLElement>(".conversation")!;
const request = studio.querySelector<HTMLElement>(".request")!;
const reply = studio.querySelector<HTMLElement>(".reply")!;
const caption = cut.querySelector<HTMLElement>(".title")!;
const title = cut.querySelector<HTMLElement>(".word")!;
const kicker = cut.querySelector<HTMLElement>(".subtitle-line")!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const thumbs = studio.querySelectorAll<HTMLImageElement>(".attachments img");
const videoFrames = typeof video.requestVideoFrameCallback === "function";
const shots = [
  { focus: "79%", kicker: "A short film", title: "Beyond" },
  { focus: "51%", kicker: "01", title: "Crossing" },
  { focus: "78%", kicker: "02", title: "Escape" },
  { focus: "78%", kicker: "In orbit", title: "Beyond" },
];
let visible = false;
let playing = !reduced.matches;
let frame = 0;

function clock(t: number) {
  return "0:" + String(Math.floor(t)).padStart(2, "0");
}

function drawCut() {
  const time = video.currentTime / video.playbackRate;
  seek.valueAsNumber = time;
  seek.style.setProperty("--played", time / Number(seek.max) * 100 + "%");
  if (elapsed.textContent !== clock(time)) {
    elapsed.textContent = clock(time);
    seek.setAttribute("aria-valuetext", Math.floor(time) + " seconds");
  }

  const index = Math.min(3, Math.floor(video.currentTime / 5));
  if (cut.dataset.shot === String(index)) return;
  const shot = shots[index]!;
  cut.dataset.shot = String(index);
  cut.style.setProperty("--focus", shot.focus);
  cut.style.setProperty("--still", `url("${thumbs[index]!.src}")`);
  title.textContent = shot.title;
  kicker.textContent = shot.kicker;
  if (!reduced.matches && !video.paused) {
    title.animate([{ opacity: 0, transform: "scale(.91)" }, { opacity: 1, transform: "none" }],
      { duration: 850, easing: "ease-out" });
  }
}

function tick() {
  drawCut();
  // Chỉ cập nhật khi có khung hình mới, kể cả lúc phim đang chờ tải.
  if (!video.paused) frame = videoFrames ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick);
}

function sync() {
  const inView = visible && !document.hidden && !document.querySelector("dialog[open]");
  if (!playing || !inView) {
    if (!video.paused) video.pause();
  } else if (video.paused) {
    video.play().catch((error: DOMException) => {
      if (error.name !== "AbortError") playing = false;
    });
  }
}
function updateControl() {
  toggle.ariaLabel = video.paused ? "Play trailer" : "Pause trailer";
  toggle.classList.toggle("playing", !video.paused);
  if (videoFrames) video.cancelVideoFrameCallback(frame);
  else cancelAnimationFrame(frame);
  tick();
}

video.addEventListener("play", updateControl);
video.addEventListener("pause", updateControl);
video.addEventListener("error", () => {
  cut.querySelector<HTMLElement>(".error")!.hidden = false;
});
toggle.addEventListener("click", () => {
  playing = video.paused;
  sync();
});
seek.addEventListener("input", () => {
  if (video.readyState === 0 && video.networkState === video.NETWORK_IDLE) video.load();
  video.currentTime = seek.valueAsNumber * video.playbackRate;
  drawCut();
});
video.addEventListener("loadedmetadata", drawCut);

function arrive(element: HTMLElement, delay = 0) {
  element.getAnimations().forEach(animation => animation.cancel());
  element.animate([{ opacity: 0, translate: "0 10px" }, { opacity: 1, translate: "0 0" }], {
    duration: 440, delay, easing: "cubic-bezier(.2,.76,.22,1)", fill: "backwards",
  });
}

const message = request.parentElement!;
const answer = reply.parentElement!;
message.dataset.initial = request.textContent!;
answer.dataset.initial = reply.textContent!;
const intro = new IntersectionObserver(entries => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  intro.disconnect();
  if (reduced.matches) return;
  arrive(message);
  thumbs.forEach((thumb, i) => arrive(thumb, 60 + i * 55));
  arrive(answer, 300);
}, { threshold: .2 });
intro.observe(conversation);

// Dùng bản phim mẫu trên máy. Mỗi lệnh thay đổi một thuộc tính, giữ nguyên các lựa chọn khác.
for (const button of studio.querySelectorAll<HTMLButtonElement>("[data-edit]")) {
  button.addEventListener("click", () => {
    const data = button.dataset;
    const active = cut.classList.toggle(data.edit!);
    const link = studio.querySelector<HTMLAnchorElement>("[data-continue]")!;
    const next = new URL(link.href);
    if (active) next.searchParams.set(data.edit!, "1");
    else next.searchParams.delete(data.edit!);
    link.href = next.href;
    button.querySelector("span")!.textContent = (active ? data.undo : data.original)!;
    button.setAttribute("aria-pressed", String(active));
    request.textContent = (active ? data.request : data.restore)!;
    reply.textContent = (active ? data.reply : data.restored)!;
    if (!reduced.matches) {
      arrive(request);
      arrive(reply, 160);
      if (data.edit === "vertical") {
        arrive(caption, 150);
        arrive(ratio);
      }
      if (data.edit === "short") arrive(duration);
    }
    if (data.edit === "short") {
      video.defaultPlaybackRate = video.playbackRate = active ? 2 : 1;
      seek.max = active ? "10" : "20";
      duration.textContent = clock(Number(seek.max));
      drawCut();
    }
    if (data.edit === "vertical") ratio.textContent = active ? "9:16" : "16:9";
  });
}

new IntersectionObserver((entries) => {
  visible = entries.at(-1)!.intersectionRatio >= .25;
  sync();
}, { threshold: .25 }).observe(cut);

const observer = new MutationObserver(sync);
for (const dialog of document.querySelectorAll("dialog")) {
  observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
}
document.addEventListener("visibilitychange", sync);
reduced.addEventListener("change", () => {
  if (reduced.matches) {
    playing = false;
    conversation.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
    cut.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
  }
  sync();
});

export {};
