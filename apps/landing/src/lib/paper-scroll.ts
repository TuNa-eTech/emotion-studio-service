import { directHero } from "./paper-film.ts";

const cinema = document.querySelector<HTMLElement>(".cinema")!;
const glider = cinema.querySelector<HTMLElement>(".glider")!;
const landing = cinema.querySelector<HTMLElement>(".flight img")!;
let destination = { x: 0, y: 0, scale: 1 };
const masthead = document.querySelector("header")!;
const film = cinema.querySelector<HTMLElement>("[data-film]")!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const scenes = Array.from(cinema.querySelectorAll<HTMLElement>("[data-stop]"), section => ({
  section,
  frame: section.querySelector<HTMLElement>(".frame")!,
  body: section.querySelector<HTMLElement>(".drawing, .frame > .container")!,
  strips: [...section.querySelectorAll<HTMLElement>(".piece")],
}));
const hero = scenes[0]!;
const day = hero.strips.filter(piece => piece.classList.contains("day"));
const night = hero.strips.filter(piece => piece.classList.contains("night"));
const chapters = [hero, ...scenes];
const markers = [hero.section, document.getElementById("prompts")!, ...scenes.slice(1).map(scene => scene.section)];
let stops: number[] = [];
let extra: number[] = [];
let pending = false;
let needsLayout = true;
let playhead = 0;
let lastTick = 0;

function clamp(t: number) { return Math.min(1, Math.max(0, t)); }
function ease(t: number) {
  const p = clamp(t);
  return p * p * (3 - 2 * p);
}

// Mỗi cảnh có chỗ dừng riêng. Chỉ cuộn phần nội dung quá cao trước khi bắt đầu xé giấy.
function layout() {
  needsLayout = false;
  cinema.classList.add("measuring");
  const height = hero.frame.clientHeight;
  const distance = Math.max(540, Math.round(height * 1.12));
  const overflow = scenes.map(({ body }) => Math.max(0, body.offsetHeight - height));
  const box = landing.getBoundingClientRect();
  destination = {
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
    scale: landing.offsetWidth / glider.offsetWidth,
  };
  cinema.classList.remove("measuring");
  extra = [overflow[0]!, ...overflow];
  let position = 0;
  stops = chapters.map(({ section }, i) => {
    const stop = position;
    if (i === 1) section.style.setProperty("--prompt-stop", stop + "px");
    else section.style.setProperty("--stop", stop + "px");
    position += extra[i]! + distance;
    return stop;
  });
  cinema.style.setProperty("--running-time", position - distance + height + "px");
}

// Hai mặt của đường xé chạy cùng hướng, cách nhau một mép giấy. Trễ từng dải
// để mảnh đầu tiên đã hạ xuống khi mảnh cuối còn nằm trên cảnh cũ.
function fly(pieces: HTMLElement[], progress: number, incoming: boolean, chapter: number) {
  pieces.forEach((piece, i) => {
    const order = chapter % 2 ? pieces.length - i - 1 : i;
    const t = clamp((progress - order * .132) / .472);
    if (t === (incoming ? 0 : 1)) {
      piece.style.visibility = "hidden";
      return;
    }
    piece.style.visibility = "";
    const u = ease(t);
    const side = (i + chapter) % 2 ? 1 : -1;
    const travel = incoming ? 1 - u : u;
    const arc = Math.sin(Math.PI * travel);
    const x = side * (incoming ? -1 : 1) * 109 * travel;
    const y = (incoming ? -1 : 1) * side * arc * (4 + 1.2 * i);
    const roll = (incoming ? -1 : 1) * arc * (i % 2 ? -8 : 7);
    piece.classList.toggle("airborne", arc > .02);
    piece.style.setProperty("--lift", String(arc));
    piece.style.setProperty("--lip", String(side * arc));
    piece.style.transform = travel === 0 ? "" :
      `translate3d(${x}vw,${y}vh,0) rotate(${roll}deg) scale(${1 + .09 * arc})`;
  });
}

function rest(pieces: HTMLElement[]) {
  for (const piece of pieces) {
    piece.style.visibility = "";
    piece.classList.remove("airborne");
    piece.style.transform = "";
    piece.style.removeProperty("--lift");
    piece.style.removeProperty("--lip");
  }
}

function flight(chapter: number, t: number) {
  const moving = chapter > 0 && t > 0 && t < 1;
  const arriving = chapter === chapters.length - 2 && moving;
  glider.style.opacity = moving ? "1" : "0";
  landing.style.visibility = arriving ? "hidden" : "";
  if (!moving) return;
  const arc = Math.sin(t * Math.PI);
  if (arriving) {
    // Khớp tâm, kích thước và góc xoay với máy bay trên tranh bến cảng.
    const u = ease(t);
    const x = -.2 * innerWidth * (1 - u) + destination.x * u + .2 * innerWidth * arc * arc;
    const y = .74 * innerHeight * (1 - u) + destination.y * u - .29 * innerHeight * arc * arc;
    const scale = 1 + .34 * arc + (destination.scale - 1) * u;
    glider.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${-6 + 31 * arc}deg) scale(${scale})`;
    return;
  }
  const reverse = chapter % 2 === 0;
  const x = (reverse ? 1 - t : t) * 144 - 22;
  const y = 56 - 29 * arc + 10 * Math.sin(t * Math.PI * 2);
  const angle = 9 + 22 * Math.cos(2 * t * Math.PI) - 12 * Math.cos(t * Math.PI);
  glider.style.transform = `translate3d(${x}vw, ${y}vh, 0) translate(-50%, -50%) scaleX(${reverse ? -1 : 1}) rotate(${angle}deg) scale(${.7 + .6 * arc})`;
}

// Làm mượt nấc cuộn của chuột. Khi thả, dừng tại đúng khung hình do vị trí cuộn chỉ định.
function draw(now: number) {
  pending = false;
  if (reduced.matches || film.classList.contains("expanded")) return;
  const jump = needsLayout;
  if (jump) layout();
  const targetY = Math.max(0, -cinema.getBoundingClientRect().top);
  const delta = targetY - playhead;
  const elapsed = Math.min(34, Math.max(1, now - lastTick));
  lastTick = now;
  if (jump || Math.abs(delta) < .75 || Math.abs(delta) > innerHeight * 1.5) {
    playhead = targetY;
  } else {
    playhead += delta * (1 - Math.exp(-elapsed / 52));
    schedule();
  }
  const y = playhead;
  const chapter = stops.findLastIndex(stop => y >= stop);
  const next = stops[chapter + 1];
  const start = stops[chapter]! + extra[chapter]!;
  const clock = next === undefined ? 0 : clamp((y - start) / (next - start));
  const t = clamp((clock - .1) / .8);
  const current = chapters[chapter]!;
  const target = chapters[chapter + 1];
  const outgoing = chapter === 0 ? 0 : ease((t - .04) / .46);
  const incoming = ease((1 - t) / .47);
  const active = chapter === 0 || t < .3 ? current : t > .7 ? target : null;
  const dayTime = chapter === 0 ? t : 1;
  const showHeader = 1 - ease(dayTime * 3.2);
  masthead.style.setProperty("--masthead", String(showHeader));
  masthead.inert = showHeader < .4;
  directHero(dayTime);
  for (const scene of scenes) {
    const { frame, strips } = scene;
    const present = (scene === current && t < 1) || (scene === target && t > 0);
    frame.classList.toggle("on", present);
    if (frame.inert !== (scene !== active)) frame.inert = scene !== active;
    if (!present) continue;
    const arriving = scene !== current;
    const read = arriving || (chapter === 0 && dayTime >= .5) ? 0 :
      Math.min(extra[chapter]!, y - stops[chapter]!);
    frame.style.setProperty("--read", read + "px");
    frame.style.setProperty("--arrive", String(arriving ? incoming : 0));
    frame.style.setProperty("--leave", String(arriving ? 0 : outgoing));
    const lift = arriving ? incoming : outgoing;
    const ink = chapter === 0 ? 1 - ease((Math.min(t, 1-t) - .06) / .21) : 1 - ease((lift - .22) / .56);
    frame.style.setProperty("--ink", String(ink));
    if (chapter === 0 && film.classList.contains("changing")) {
      fly(day, t, false, chapter);
      fly(night, t, true, chapter);
    } else if (t === 0 || t === 1 || chapter === 0) {
      rest(strips);
    } else {
      const artwork = scene === hero ? (film.classList.contains("moonlit") ? night : day) : strips;
      fly(artwork, t, arriving, chapter);
    }
  }
  flight(chapter, t);
}

function schedule() {
  if (pending || reduced.matches) return;
  pending = true;
  requestAnimationFrame(draw);
}

function measure() {
  needsLayout = true;
  schedule();
}

function configure() {
  cinema.classList.toggle("pinned", !reduced.matches);
  if (!reduced.matches) {
    needsLayout = true;
    draw(performance.now());
    return;
  }
  masthead.inert = false;
  landing.style.visibility = "";
  film.classList.remove("changing");
  for (const { frame, strips } of scenes) {
    frame.inert = false;
    frame.classList.remove("on");
    for (const key of ["--arrive", "--leave", "--ink", "--read"]) frame.style.removeProperty(key);
    rest(strips);
  }
}

window.addEventListener("scroll", schedule, { passive: true });
window.addEventListener("resize", measure);
window.addEventListener("pageshow", measure);
cinema.addEventListener("toggle", measure, true);
cinema.addEventListener("click", event => {
  if ((event.target as Element).closest("[data-edit]")) measure();
  else schedule();
});
document.fonts.ready.then(measure);
// Giữ đúng cảnh khi người xem đổi tùy chọn giảm chuyển động giữa chừng.
// Hai bố cục có độ dài khác nhau nên không thể giữ nguyên số pixel đã cuộn.
reduced.addEventListener("change", () => {
  const positions = markers.map(marker => Math.abs(marker.getBoundingClientRect().top));
  const closest = markers[positions.indexOf(Math.min(...positions))]!;
  configure();
  closest.scrollIntoView({ block: "start", behavior: "instant" });
  measure();
});
configure();
