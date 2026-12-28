const film = document.querySelector<HTMLElement>("[data-film]")!;
const slider = film.querySelector<HTMLInputElement>(".track input")!;
const head = film.querySelector<HTMLElement>(".head")!;
const panel = film.closest<HTMLElement>(".frame")!;
const clock = film.querySelector<HTMLElement>("[data-time]")!;
const play = film.querySelector<HTMLButtonElement>(".toggle")!;
const expand = film.querySelector<HTMLButtonElement>(".expand")!;
const layers = film.querySelector<HTMLElement>("#layers")!;
const layersButton = film.querySelector<HTMLButtonElement>(".layers")!;
const scene = film.querySelector<HTMLElement>(".scenery")!;
const hero = film.closest<HTMLElement>(".hero")!;
const intro = hero.querySelector<HTMLElement>(".intro")!;
const prompts = hero.querySelector<HTMLElement>(".prompts")!;
const marker = hero.querySelector<HTMLElement>("#prompts")!;
const choices = prompts.querySelectorAll<HTMLButtonElement>("[data-prompt]");
const whale = scene.querySelector<HTMLElement>(".whale img")!;
const tide = scene.querySelector<HTMLElement>(".waves")!;
const birds = scene.querySelector<SVGElement>(".birds")!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const duration = Number(slider.max);
let seconds = slider.valueAsNumber;
let playing = !reduced.matches;
let visible = false;
let frame = 0;
let last = 0;
let lastSecond = -1;

// Mọi lớp dùng chung đồng hồ để lúc kéo thanh tua, cả cảnh đi theo đúng nhịp.
function draw(time: number) {
  const phase = time * 2 * Math.PI / duration;
  const wave = Math.sin(phase);
  whale.style.transform = `translate(${-4 * wave}%, ${-5 * Math.cos(phase)}%) rotate(${-8 + 3 * wave}deg)`;
  tide.style.transform = `translate(${1.4 * Math.cos(phase)}%, ${1.1 * Math.sin(3 * phase)}%)`;
  birds.style.transform = `translate(${27 * wave}%, ${16 * Math.sin(2 * phase)}%)`;
  // cqw đo theo chiều rộng thanh tua. Đổi transform không đẩy lại cả hàng ảnh.
  head.style.transform = `translate3d(${time / duration * 100}cqw, 0, 0)`;
  const value = Math.floor(time);
  if (value !== lastSecond) {
    lastSecond = value;
    slider.valueAsNumber = time;
    clock.textContent = "00:" + String(value).padStart(2, "0");
    slider.setAttribute("aria-valuetext", value === 1 ? "1 second" : value + " seconds");
  }
}

function tick(now: number) {
  if (last) seconds = (seconds + (now - last) / 1000) % duration;
  last = now;
  draw(seconds);
  frame = requestAnimationFrame(tick);
}

function sync() {
  cancelAnimationFrame(frame);
  if (panel.inert && layers.matches(":popover-open")) layers.hidePopover();
  last = 0;
  play.ariaPressed = String(playing);
  play.ariaLabel = playing ? "Pause animation" : "Play animation";
  if (visible && !panel.inert && playing && !document.hidden && !document.querySelector("dialog[open]")) {
    frame = requestAnimationFrame(tick);
  } else {
    slider.valueAsNumber = seconds;
  }
}

function toggle() {
  playing = !playing;
  sync();
}

play.addEventListener("click", toggle);
slider.addEventListener("input", () => {
  playing = false;
  seconds = slider.valueAsNumber;
  sync();
  draw(seconds);
});
slider.addEventListener("keydown", (event) => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    slider.valueAsNumber = seconds + (event.key === "ArrowRight" ? 1 : -1);
    slider.dispatchEvent(new Event("input"));
  }
});

const controls = layers.querySelectorAll("input");
function showLayer(control: HTMLInputElement) {
  scene.querySelector(`[data-art="${control.value}"]`)!.toggleAttribute("hidden", !control.checked);
}

// Các câu lệnh mẫu chỉ chuyển cảnh minh họa tại chỗ, không gửi yêu cầu tạo video.
function preview(index: number) {
  choices.forEach((button, i) => button.ariaPressed = String(index === i));
  film.classList.toggle("moonlit", index === 2);
  controls.forEach((control) => {
    control.checked = index !== 0 || control.value === "tide";
    showLayer(control);
  });
}

let manual = false;
let position = 0;
choices.forEach((button, index) => button.addEventListener("click", () => {
  manual = true;
  film.classList.remove("changing");
  preview(index);
}));
for (const control of controls) {
  control.addEventListener("change", () => {
    manual = true;
    showLayer(control);
    choices.forEach((button) => button.ariaPressed = "false");
  });
}

function placeLayers() {
  const box = layersButton.getBoundingClientRect();
  layers.style.right = Math.max(12, innerWidth - box.right) + "px";
  layers.style.bottom = Math.max(12, Math.min(innerHeight - box.top + 8, innerHeight - 250)) + "px";
}
layers.addEventListener("beforetoggle", placeLayers);

// Trình duyệt di động không phải lúc nào cũng cho phép toàn màn hình.
function setExpanded(active: boolean) {
  if (active === film.classList.contains("expanded")) return;
  film.classList.toggle("expanded", active);
  expand.ariaLabel = active ? "Exit full screen" : "Full screen";
  expand.ariaPressed = String(active);
  for (const node of document.querySelectorAll<HTMLElement>("header, .hero .copy, footer")) {
    node.inert = active;
  }
  if (active) void film.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement === film) void document.exitFullscreen();
  expand.focus({ preventScroll: true });
  parallax();
  window.dispatchEvent(new Event("scroll"));
}

expand.addEventListener("click", () => setExpanded(!film.classList.contains("expanded")));
document.addEventListener("fullscreenchange", () => setExpanded(document.fullscreenElement === film));
document.addEventListener("keydown", (event) => {
  if (!film.classList.contains("expanded") || layers.matches(":popover-open")) return;
  if (event.key === "Escape") setExpanded(false);
  if (event.code === "Space" && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    toggle();
  }
});

// Cuộn tự nhiên, lớp trời trôi chậm nhất. Dừng toàn bộ khi khuất hoặc khi giảm chuyển động.
let pan = 0;
let pending = false;
export function directHero(progress: number) {
  if (position === progress) return;
  position = progress;
  if (layers.matches(":popover-open")) layers.hidePopover();
  film.classList.toggle("changing", !manual && progress > 0 && progress < 1);
  parallax();
}
function parallax() {
  pending = false;
  const expanded = film.classList.contains("expanded");
  const progress = reduced.matches ? Math.max(0, Math.min(1, -hero.getBoundingClientRect().top / marker.offsetTop)) : position;
  const editing = progress >= .48;
  if (intro.inert !== editing && !expanded) {
    const moveFocus = hero.querySelector(".copy")!.contains(document.activeElement);
    intro.inert = editing;
    prompts.inert = !editing;
    if (!manual) preview(editing ? 2 : 1);
    if (moveFocus) {
      const target = editing ? prompts.querySelector("h2")! : sample;
      target.focus({ preventScroll: true });
    }
  }
  const moving = !reduced.matches && !expanded;

  const shift = moving ? progress : 0;
  // Mở các vệt giấy khi đổi ngày sang đêm, khép lại rồi tách lần nữa khi qua cảnh núi.
  const split = Math.sin(Math.PI * shift) ** 2 * .62;
  scene.style.setProperty("--split", String(split));
  intro.style.setProperty("--rise", `${-shift * 22}%`);
  scene.style.setProperty("--zoom", String(1 + shift * .085));
  scene.style.setProperty("--mid", `${shift * 3}%`);
  scene.style.setProperty("--near", `${shift * 1.3}%`);
  scene.style.setProperty("--pan", `${moving ? pan : 0}px`);
}
function schedule() {
  if (!visible || pending) return;
  pending = true;
  requestAnimationFrame(parallax);
}

window.addEventListener("scroll", () => { if (reduced.matches) schedule(); }, { passive: true });
window.addEventListener("resize", () => {
  if (layers.matches(":popover-open")) placeLayers();
  schedule();
});
film.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse" || reduced.matches) return;
  pan = (event.clientX / innerWidth - .5) * 19;
  schedule();
});
film.addEventListener("pointerleave", () => {
  pan = 0;
  schedule();
});

const sample = intro.querySelector<HTMLAnchorElement>("[data-sample]")!;
hero.classList.add("ready");
sample.href = "#prompts";
sample.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) return;
  // Giữ tiêu điểm ở phần giới thiệu cho đến khi các lựa chọn hiện ra.
  event.preventDefault();
  marker.scrollIntoView();
});
draw(seconds);
parallax();
new IntersectionObserver(([entry]) => {
  visible = !!entry?.isIntersecting;
  schedule();
  sync();
}).observe(film);

const observer = new MutationObserver(sync);
observer.observe(panel, { attributes: true, attributeFilter: ["inert"] });
for (const dialog of document.querySelectorAll("dialog")) {
  observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
}
document.addEventListener("visibilitychange", sync);
reduced.addEventListener("change", () => {
  if (reduced.matches) playing = false;
  parallax();
  sync();
});
