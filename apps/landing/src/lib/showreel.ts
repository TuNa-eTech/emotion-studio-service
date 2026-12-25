const hero = document.querySelector<HTMLElement>(".hero")!;
const video = hero.querySelector("video")!;
const play = hero.querySelector<HTMLButtonElement>(".toggle")!;
const expand = hero.querySelector<HTMLButtonElement>(".expand")!;
const watch = hero.querySelector<HTMLButtonElement>("[data-watch]")!;
const timeline = hero.querySelector<HTMLElement>(".timeline")!;
const slider = timeline.querySelector("input")!;
const clips = timeline.querySelectorAll<HTMLElement>(".clip");
const preview = timeline.querySelector<HTMLElement>(".scrub-preview")!;
const previewImage = preview.querySelector("img")!;
const previewTime = preview.querySelector("span")!;
const clock = hero.querySelector<HTMLElement>("[data-time]")!;
const error = hero.querySelector<HTMLElement>('[role="alert"]')!;
const duration = Number(slider.max);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;

let frame: number;
let returnFocus: HTMLElement;
let visible = false;
let automatic = true;
let currentClip = -1;
let hoverClip = -1;

const timecode = (seconds: number) => `00:${String(Math.floor(seconds)).padStart(2, "0")}`;
const clipAt = (progress: number) => Math.min(clips.length - 1, Math.floor(progress * clips.length));

function updateTime(seconds: number) {
  const whole = Math.floor(seconds);
  const progress = seconds / duration;
  if (clock.textContent !== timecode(whole)) {
    clock.textContent = timecode(whole);
    slider.setAttribute("aria-valuetext", whole === 1 ? "1 second" : `${whole} seconds`);
  }
  slider.valueAsNumber = seconds;
  timeline.style.setProperty("--progress", `${progress * 100}%`);
  const next = clipAt(progress);
  if (currentClip !== next) {
    clips[currentClip]?.classList.remove("active");
    clips[next]?.classList.add("active");
    currentClip = next;
  }
}

function tick() {
  updateTime(video.currentTime);
  if (!video.paused) frame = requestAnimationFrame(tick);
}

function updateButton() {
  play.ariaPressed = String(!video.paused);
  play.ariaLabel = video.paused ? "Play" : "Pause";
  cancelAnimationFrame(frame);
  tick();
}

async function start() {
  error.hidden = true;
  video.loop = automatic;
  video.muted = true;
  try {
    await video.play();
  } catch (cause) {
    // Trình duyệt có thể chặn tự phát. Vẫn giữ ảnh bìa và nút phát thủ công.
    if (!automatic && !(cause instanceof DOMException && cause.name === "AbortError")) error.hidden = false;
  }
}

function takeControl() {
  automatic = false;
  video.loop = false;
}

function togglePlayback() {
  takeControl();
  if (video.paused) void start();
  else video.pause();
}

video.addEventListener("play", updateButton);
video.addEventListener("pause", updateButton);
video.addEventListener("seeked", () => updateTime(video.currentTime));
video.addEventListener("error", () => { error.hidden = false; });
play.addEventListener("click", togglePlayback);
updateTime(0);

// Xem trước theo vị trí con trỏ, không can thiệp vào đoạn đang phát.
slider.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse") return;
  const { left, width } = slider.getBoundingClientRect();
  const progress = Math.max(0, Math.min(1, (event.clientX - left) / width));
  const next = clipAt(progress);
  if (hoverClip !== next) {
    previewImage.src = clips[next]!.dataset["thumb"]!;
    hoverClip = next;
  }
  preview.style.setProperty("--scrub", `${progress * 100}%`);
  previewTime.textContent = timecode(progress * duration);
});

slider.addEventListener("input", () => {
  takeControl();
  const time = slider.valueAsNumber;
  if (video.readyState === 0) video.preload = "auto";
  video.currentTime = time;
  updateTime(time);
});
slider.addEventListener("keydown", (event) => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    slider.valueAsNumber += event.key === "ArrowRight" ? 1 : -1;
    slider.dispatchEvent(new Event("input"));
  }
});

// Giữ được chế độ xem phim trên cả thiết bị không hỗ trợ Fullscreen API.
function setExpanded(active: boolean, opener = expand) {
  if (hero.classList.contains("expanded") === active) return;
  takeControl();
  hero.classList.toggle("expanded", active);
  expand.ariaPressed = String(active);
  expand.ariaLabel = active ? "Exit full screen" : "Full screen";
  for (const element of document.querySelectorAll<HTMLElement>("header, main > :not(.hero), footer")) {
    element.inert = active;
  }
  if (active) {
    returnFocus = opener;
    expand.focus({ preventScroll: true });
    void hero.requestFullscreen?.().catch(() => {});
  } else {
    video.pause();
    if (document.fullscreenElement === hero) void document.exitFullscreen();
    returnFocus.focus({ preventScroll: true });
  }
}

watch.addEventListener("click", () => {
  setExpanded(true, watch);
  video.currentTime = 0;
  void start();
});
expand.addEventListener("click", () => setExpanded(!hero.classList.contains("expanded")));
document.addEventListener("fullscreenchange", () => setExpanded(document.fullscreenElement === hero));
document.addEventListener("keydown", (event) => {
  if (!hero.classList.contains("expanded")) return;
  if (event.key === "Escape") setExpanded(false);
  if (event.code === "Space" && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    togglePlayback();
  }
});

// Chỉ tự phát khi phần đầu trang còn trong tầm nhìn và người xem chưa tự điều khiển.
function syncPlayback() {
  if (document.hidden || !visible || (automatic && (reducedMotion.matches || connection?.saveData))) {
    video.pause();
  } else if (automatic && video.paused) {
    void start();
  }
}

reducedMotion.addEventListener("change", syncPlayback);
document.addEventListener("visibilitychange", syncPlayback);
new IntersectionObserver(([entry]) => {
  visible = !!entry && entry.intersectionRatio >= 0.25;
  syncPlayback();
}, { threshold: 0.25 }).observe(hero);
