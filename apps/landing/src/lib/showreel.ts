const hero = document.querySelector<HTMLElement>(".hero")!;
const video = hero.querySelector("video")!;
const controls = hero.querySelector<HTMLElement>(".transport")!;
const toggle = controls.querySelector<HTMLButtonElement>("[data-toggle]")!;
const seek = controls.querySelector("input")!;
const scrub = controls.querySelector<HTMLElement>(".scrub")!;
const preview = scrub.querySelector<HTMLElement>(".thumbnail")!;
const stamp = preview.querySelector("span")!;
const clock = controls.querySelector<HTMLElement>(".clock span")!;
const cursor = controls.querySelector<HTMLElement>(".position")!;
const clips = controls.querySelectorAll<HTMLElement>(".clip");
const duration = Number(seek.max);
const shot = duration / clips.length;
const fps = 24;
const pad = (n: number) => String(n).padStart(2, "0");
function timecode(time: number) {
  const seconds = Math.floor(time);
  return `00:${pad(seconds)}:${pad(Math.floor((time - seconds) * fps))}`;
}
let frame = 0;
let selected = -1;

function draw(time: number) {
  const seconds = Math.floor(time);
  const index = Math.min(clips.length - 1, Math.floor(time / shot));
  if (index !== selected) {
    clips[selected]?.classList.remove("active");
    clips[index]?.classList.add("active");
    selected = index;
  }
  clock.textContent = timecode(time);
  cursor.style.transform = `translateX(${100 * time / duration}%)`;
  seek.valueAsNumber = time;
  seek.setAttribute("aria-valuetext", seconds + " seconds of " + duration);
}

function jump(time: number) {
  if (video.networkState === video.NETWORK_IDLE && !video.readyState) video.load();
  video.currentTime = time;
  draw(time);
}

function tick() {
  draw(video.currentTime);
  if (!video.paused) frame = requestAnimationFrame(tick);
}

function sync() {
  toggle.ariaLabel = video.paused ? "Play showreel" : "Pause showreel";
  toggle.classList.toggle("is-playing", !video.paused);
  cancelAnimationFrame(frame);
  tick();
}

function play() {
  if (video.readyState === 0) jump(seek.valueAsNumber);
  void video.play().catch(() => sync());
}

toggle.addEventListener("click", () => video.paused ? play() : video.pause());
controls.querySelector("[data-next]")!.addEventListener("click", () => jump(((selected + 1) % clips.length) * shot));
controls.querySelector("[data-previous]")!.addEventListener("click", () => jump(((selected + clips.length - 1) % clips.length) * shot));
seek.addEventListener("input", () => jump(seek.valueAsNumber));

// Thanh phim chứa 4 hàng, mỗi hàng 4 khung hình. Rê chuột không cần tải video.
seek.addEventListener("pointermove", event => {
  if (event.pointerType !== "mouse") return;
  const bounds = seek.getBoundingClientRect();
  const x = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
  const point = x / bounds.width;
  const cell = Math.min(15, Math.floor(point * 16));
  scrub.hidden = false;
  const radius = preview.offsetWidth / 2;
  scrub.style.transform = `translateX(${x}px)`;
  preview.style.left = Math.min(bounds.width - radius, Math.max(radius, x)) - x + "px";
  preview.style.backgroundPosition = `${cell % 4 / 3 * 100}% ${Math.floor(cell / 4) / 3 * 100}%`;
  stamp.textContent = timecode(point * duration);
});
seek.addEventListener("pointerleave", () => { scrub.hidden = true; });
video.addEventListener("play", sync);
video.addEventListener("pause", sync);
video.addEventListener("seeked", () => draw(video.currentTime));
video.addEventListener("error", () => {
  controls.querySelectorAll("button, input").forEach(node => node.setAttribute("disabled", ""));
  controls.querySelector(".fullscreen span")!.textContent = "Open video";
});

const expand = controls.querySelector<HTMLAnchorElement>(".fullscreen")!;
expand.addEventListener("click", async event => {
  if (video.error || !video.requestFullscreen || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  try {
    await video.requestFullscreen();
    video.controls = true;
    play();
  } catch {
    location.assign(expand.href);
  }
});
video.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) {
    video.controls = false;
    video.pause();
  }
});

new IntersectionObserver(([entry]) => {
  if (!entry?.isIntersecting && !document.fullscreenElement) video.pause();
}).observe(hero);
document.addEventListener("visibilitychange", () => { if (document.hidden) video.pause(); });
for (const dialog of document.querySelectorAll("dialog")) {
  new MutationObserver(() => { if (dialog.open) video.pause(); }).observe(dialog, { attributeFilter: ["open"] });
}

// Chỉ nạp phim khi người xem tương tác lần đầu.
draw(seek.valueAsNumber);

export {};
