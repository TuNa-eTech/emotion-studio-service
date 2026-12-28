const studio = document.querySelector<HTMLElement>("#studio")!;
const panel = studio.querySelector<HTMLElement>(".frame")!;
const demo = studio.querySelector<HTMLElement>(".demo")!;
const cut = studio.querySelector<HTMLElement>(".cut")!;
const video = cut.querySelector("video")!;
const toggle = cut.querySelector<HTMLButtonElement>(".toggle-cut")!;
const seek = cut.querySelector("input")!;
const elapsed = cut.querySelector<HTMLElement>(".time")!;
const duration = cut.querySelector<HTMLElement>(".duration")!;
const ratio = cut.querySelector<HTMLElement>(".ratio")!;
const request = studio.querySelector<HTMLElement>(".request")!;
const reply = studio.querySelector<HTMLElement>(".reply")!;
const title = cut.querySelector<HTMLElement>(".word")!;
const kicker = cut.querySelector<HTMLElement>(".subtitle-line")!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const thumbs = studio.querySelectorAll<HTMLImageElement>(".attachments img");
const videoFrames = typeof video.requestVideoFrameCallback === "function";
const shots = [
  { focus: "79%", kicker: "A short film", title: "Beyond" },
  { focus: "51%", kicker: "01", title: "The crossing" },
  { focus: "78%", kicker: "02", title: "Escape" },
  { focus: "78%", kicker: "In orbit", title: "Beyond" },
];
let visible = false;
let wasInView = false;
let playing = !reduced.matches;
let assembled = false;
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

function stopEffects() {
  studio.classList.remove("started");
  demo.getAnimations({ subtree: true }).forEach(animation => animation.cancel());
}

function sync() {
  const inView = visible && !panel.inert && !document.hidden && !document.querySelector("dialog[open], .film.expanded");
  if (inView && !assembled) {
    assembled = true;
    if (!reduced.matches) assemble();
  } else if (!inView && wasInView) {
    stopEffects();
  }
  wasInView = inView;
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

// Dùng bản phim mẫu trên máy. Mỗi lệnh thay đổi một thuộc tính, giữ nguyên các lựa chọn khác.
for (const button of studio.querySelectorAll<HTMLButtonElement>("[data-edit]")) {
  button.addEventListener("click", () => {
    const data = button.dataset;
    const active = cut.classList.toggle(data.edit!);
    button.querySelector("span")!.textContent = (active ? data.undo : data.original)!;
    request.textContent = (active ? data.request : data.restore)!;
    reply.textContent = (active ? data.reply : data.restored)!;
    if (!reduced.matches) {
      [request, reply].forEach((text, i) => {
        text.getAnimations().forEach(effect => effect.cancel());
        text.animate([{ opacity: 0, translate: "0 8px" }, { opacity: 1, translate: "0" }],
          { duration: 300, delay: i * 120, fill: "backwards" });
      });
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

// Bốn ảnh rời khỏi tin nhắn, ghép thành khung hình rồi mở ra để lộ bản dựng.
function assemble() {
  studio.classList.add("started");
  const frames = studio.querySelectorAll<HTMLElement>(".assembly img");
  const sources = Array.from(thumbs, thumb => thumb.getBoundingClientRect());
  const targets = Array.from(frames, frame => frame.getBoundingClientRect());
  frames.forEach((strip, i) => {
    const from = sources[i]!;
    const to = targets[i]!;
    const x = from.left + from.width / 2 - to.left - to.width / 2;
    const y = from.top + from.height / 2 - to.top - to.height / 2;
    const side = i % 2 ? -1 : 1;
    strip.animate([
      { opacity: 0, transform: `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})` },
      { offset: .3, opacity: 1, transform: `translate(${x * .53}px, ${y * .55 - 22}px) scale(.56) rotate(${side * 11}deg)` },
      { offset: .6, opacity: 1, transform: "none" },
      { offset: .8, opacity: 1, transform: "none" },
      { opacity: 0, transform: `translateY(${side * 34}%) rotate(${side * 6}deg)` },
    ], { duration: 920, delay: 50 + i * 75, easing: "ease-in-out" });
  });
}

new IntersectionObserver((entries) => {
  visible = entries.at(-1)!.intersectionRatio >= .25;
  sync();
}, { threshold: .25 }).observe(cut);

const observer = new MutationObserver(sync);
observer.observe(panel, { attributes: true, attributeFilter: ["inert"] });
for (const dialog of document.querySelectorAll("dialog")) {
  observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
}
observer.observe(document.querySelector("[data-film] .expand")!, { attributes: true, attributeFilter: ["aria-pressed"] });
document.addEventListener("visibilitychange", sync);
reduced.addEventListener("change", () => {
  if (reduced.matches) {
    playing = false;
    stopEffects();
  }
  sync();
});

export {};
