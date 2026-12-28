import { directHero } from "./paper-film.ts";

const cinema = document.querySelector<HTMLElement>(".cinema")!;
const glider = cinema.querySelector<HTMLElement>(".glider")!;
const landing = cinema.querySelector<HTMLElement>(".flight img")!;
let destination = { x: 0, y: 0, scale: 1 };
const route = cinema.querySelector<SVGElement>(".flight svg")!;
const masthead = document.querySelector("header")!;
const film = cinema.querySelector<HTMLElement>("[data-film]")!;
const trailer = cinema.querySelector<HTMLVideoElement>("video[data-poster]")!;
const prints = cinema.querySelectorAll<HTMLImageElement>("#examples img");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const scenes = Array.from(cinema.querySelectorAll<HTMLElement>("[data-stop]"), section => ({
  section,
  frame: section.querySelector<HTMLElement>(".frame")!,
  body: section.querySelector<HTMLElement>(".drawing, .frame > .container")!,
  visible: false,
  strips: [...section.querySelectorAll<HTMLElement>(".piece")],
}));
const hero = scenes[0]!;
const day = hero.strips.filter(piece => piece.classList.contains("day"));
const night = hero.strips.filter(piece => piece.classList.contains("night"));
const chapters = [hero, ...scenes];
const markers = [hero.section, document.getElementById("prompts")!, ...scenes.slice(1).map(scene => scene.section)];
const links = cinema.querySelectorAll<HTMLAnchorElement>(".chapters a");
let selected = -1;
let stops: number[] = [];
let extra: number[] = [];
let pending = false;
let needsLayout = true;
let playhead = 0;
let lastTick = 0;

// Bắt đầu tải trước cảnh kế tiếp. Nhảy thẳng bằng liên kết hoặc lịch sử
// cũng đi qua đây, giữ lại ảnh đã tải cho chiều cuộn ngược.
let prepared = -1;
function prepare(chapter: number) {
  if (chapter <= prepared) return;
  if (prepared < 0) cinema.classList.add("sky-ready");
  if (prepared < 1 && chapter >= 1) {
    cinema.classList.add("studio-ready");
    trailer.poster = trailer.dataset.poster!;
  }
  if (prepared < 2 && chapter >= 2) {
    cinema.classList.add("prints-ready");
    for (const img of prints) void img.decode().catch(() => {});
  }
  prepared = chapter;
}

function clamp(t: number) { return Math.min(1, Math.max(0, t)); }
function ease(t: number) {
  const p = clamp(t);
  return p * p * (3 - 2 * p);
}

// Mỗi cảnh giữ chỗ trong luồng cuộn thông thường, kể cả phần nội dung cao hơn
// màn hình. Chỉ đo khi kích thước thay đổi, không đọc hình học khi đang vẽ.
let width = 0;
let height = 0;
let stride = 0;
let origin = 0;
let targetY = 0;
let settling: { from: number; to: number; start: number } | undefined;
function layout() {
  needsLayout = false;
  const oldWidth = width;
  width = hero.frame.clientWidth;
  height = hero.frame.clientHeight;
  origin = cinema.getBoundingClientRect().top + scrollY;
  const overflow = scenes.map(({ body }) => Math.max(0, body.offsetHeight - height));
  overflow[0] = Math.max(overflow[0]!, film.offsetTop + film.offsetHeight - height);
  const box = landing.getBoundingClientRect();
  destination = {
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
    scale: landing.offsetWidth / glider.offsetWidth,
  };

  // Không dời tất cả các mốc chỉ vì thanh địa chỉ trên điện thoại ẩn/hiện.
  const distance = Math.max(480, height);
  if (oldWidth !== width || Math.abs(distance - stride) > stride * .2) stride = distance;
  const spans = [overflow[0]!, ...overflow];
  let position = 0;
  const offsets = chapters.map((_, i) => {
    const start = position;
    position += spans[i]! + (i === chapters.length - 1 ? height : stride);
    return start;
  });
  const scroll = scrollY;
  targetY = Math.max(0, scroll - origin);
  const index = stops.findLastIndex(stop => targetY >= stop);
  if (index >= 0) {
    // Giữ nguyên đoạn đang đọc khi đổi hướng màn hình hoặc mở/đóng FAQ.
    const local = targetY - stops[index]!;
    const past = local - extra[index]!;
    const next = stops[index + 1];
    const progress = next && past > 0 ? past / (next - stops[index]! - extra[index]!) : 0;
    const offset = next === undefined ? local :
      past <= 0 ? Math.min(local, spans[index]!) : spans[index]! + progress * stride;
    targetY = offsets[index]! + offset;
  }
  stops = offsets;
  extra = spans;
  hero.section.style.setProperty("--prompt-stop", stops[1] + "px");
  scenes.forEach(({ section }, i) => {
    const start = i === 0 ? 0 : stops[i + 1]!;
    section.style.setProperty("--span", ((stops[i + 2] ?? position) - start) + "px");
  });
  if (Math.abs(targetY + origin - scroll) > 1) window.scrollTo({top: targetY + origin, behavior: "instant"});
}

// Cạnh xé tĩnh nằm trên dải giấy. Khi bay chỉ cần dịch lớp đã vẽ.
const travelByPiece = new WeakMap<HTMLElement, number>();
function place(piece: HTMLElement, travel: number, i: number) {
  const last = travelByPiece.get(piece) ?? 0;
  if (last === travel) return;
  travelByPiece.set(piece, travel);
  const distance = Math.abs(travel);
  const flying = distance > 0 && distance < 1;
  if (!flying || !last || Math.abs(last) === 1) {
    piece.style.visibility = distance === 1 ? "hidden" : "";
    piece.classList.toggle("airborne", flying);
  }
  if (!flying) {
    piece.style.transform = "";
    return;
  }
  const arc = Math.sin(Math.PI * travel);
  const y = arc * (2 + .65 * i);
  const roll = arc * (i % 2 ? -4 : 4);
  piece.style.transform = `translate3d(${travel * 109}vw,${y}vh,0) rotate(${roll}deg)`;
}

function fly(pieces: HTMLElement[], progress: number, incoming: boolean, chapter: number) {
  pieces.forEach((piece, i) => {
    const order = chapter % 2 ? pieces.length - i - 1 : i;
    const t = ease((progress - order * .13) / .48);
    const side = (i + chapter) % 2 ? 1 : -1;
    place(piece, side * (incoming ? t - 1 : t), i);
  });
}

function rest(pieces: HTMLElement[]) {
  pieces.forEach((piece, i) => place(piece, 0, i));
}

function setValue(body: HTMLElement, key: string, value: number, unit = "") {
  const text = +value.toFixed(4) + unit;
  if (body.style.getPropertyValue(key) !== text) body.style.setProperty(key, text);
}

// Đầu và cuối nhịp để người xem đọc và thao tác. Phần giữa dành cho chuyển cảnh.
function progressAt(chapter: number, y: number) {
  if (chapter === chapters.length - 1) return 0;
  const start = stops[chapter]! + extra[chapter]!;
  return clamp(((y - start) / stride - .09) / .76);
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
    const x = -.2 * width * (1 - u) + destination.x * u + .2 * width * arc * arc;
    const y = .74 * height * (1 - u) + destination.y * u - .29 * height * arc * arc;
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

// Cử chỉ liên tục đi sát ngón tay. Chỉ giảm độ giật của các nấc lăn lớn,
// không chạy thêm một đoạn quán tính sau khi trang đã dừng.
function draw(now: number) {
  pending = false;
  if (reduced.matches || film.classList.contains("expanded")) return;
  const jump = needsLayout;
  if (jump) layout();
  const finishing = settling !== undefined;
  if (settling) {
    const { from, to, start } = settling;
    const progress = (now - start) / 340;
    targetY = from + (to - from) * ease(progress);
    window.scrollTo({ top: origin + targetY, behavior: "instant" });
    if (progress >= 1) settling = undefined;
    else schedule();
  }
  const delta = targetY - playhead;
  const elapsed = Math.min(34, Math.max(1, now - lastTick));
  lastTick = now;
  if (jump || finishing || Math.abs(delta) < 40 || Math.abs(delta) > height * .8) {
    playhead = targetY;
  } else {
    playhead += delta * (1 - Math.exp(-elapsed / 24));
    schedule();
  }
  const y = playhead;
  const chapter = stops.findLastIndex(stop => y >= stop);
  const t = progressAt(chapter, y);
  const highlighted = t < .5 ? chapter : chapter + 1;
  if (y > 0) prepare(highlighted);
  if (selected !== highlighted) {
    links[selected]?.removeAttribute("aria-current");
    links[highlighted]!.setAttribute("aria-current", "step");
    selected = highlighted;
  }
  const current = chapters[chapter]!;
  const target = chapters[chapter + 1];
  const outgoing = chapter === 0 ? 0 : ease((t - .1) / .38);
  const incoming = ease((.9 - t) / .38);
  const active = chapter === 0 || t < .23 ? current : t > .77 ? target : null;

  const dayTime = chapter === 0 ? t : 1;
  const showHeader = 1 - ease(dayTime * 3.2);
  masthead.style.opacity = String(showHeader);
  // Khi phần giới thiệu cao hơn màn hình, tiêu đề và thanh đầu trang đi cùng nhau.
  masthead.style.translate = extra[0] ? `0 -${Math.min(y, extra[0])}px` : "";
  if (masthead.inert !== (showHeader < .4)) masthead.inert = showHeader < .4;
  directHero(dayTime);

  for (const scene of scenes) {
    const { frame, strips, body } = scene;
    const present = (scene === current && t < 1) || (scene === target && t > 0);
    if (frame.inert !== (scene !== active)) frame.inert = scene !== active;
    if (scene.visible !== present) {
      scene.visible = present;
      frame.classList.toggle("on", present);
      if (!present) rest(strips);
    }
    if (!present) continue;
    const arriving = scene !== current;
    const read = arriving ? 0 : Math.min(extra[chapter]!, y - stops[chapter]!) *
      (chapter === 0 ? 1 - ease((t - .25) / .5) : 1);
    const lift = arriving ? incoming : outgoing;
    const ink = chapter === 0 ? 1 - ease((Math.min(t, 1-t) - .15) / .25) : 1 - ease((lift - .25) / .65);
    // Đặt biến trên nhóm chữ, không làm trình duyệt tính lại cả phông tranh.
    setValue(body, "--read", read, "px");
    setValue(body, "--arrive", arriving ? incoming : 0);
    setValue(body, "--leave", arriving ? 0 : outgoing);
    setValue(body, "--ink", ink);
    if (scene === chapters.at(-1)) route.style.opacity = String(ink);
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
  settling = undefined;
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
  prepare(chapters.length - 1);
  masthead.style.opacity = "";
  masthead.style.translate = "";
  route.style.opacity = "";
  stops = [];
  landing.style.visibility = "";
  film.classList.remove("changing");
  for (const scene of scenes) {
    const { body, frame, strips } = scene;
    scene.visible = false;
    frame.inert = false;
    frame.classList.remove("on");
    for (const key of ["--arrive", "--leave", "--ink", "--read"]) body.style.removeProperty(key);
    rest(strips);
  }
}

// Chỉ ghép nốt khi đã thả tay giữa hai cảnh. Không chặn wheel, touch hay phím
// và không kéo trang khỏi phần văn bản dài, câu hỏi đang mở hoặc chân trang.
let settleTimer = 0;
let forward = true;
function interrupt() {
  window.clearTimeout(settleTimer);
  settling = undefined;
}

function settle() {
  if (reduced.matches || document.hidden || needsLayout || film.classList.contains("expanded") ||
      document.querySelector("dialog[open]")) return;
  const chapter = stops.findLastIndex(stop => targetY >= stop);
  const t = progressAt(chapter, targetY);
  if (t < .2 || t > .8) return;
  const previous = chapter === 0 ? 0 : stops[chapter]! + extra[chapter]!;
  const to = forward ? stops[chapter + 1]! : previous;
  settling = { from: targetY, to, start: performance.now() };
  schedule();
}

function onRelease() {
  if (settling) return;
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(settle, 280);
}

// Trả quyền điều khiển ngay cả khi trình duyệt vẫn đang cuộn tới điểm dừng.
for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
  window.addEventListener(type, interrupt, { passive: true });
}
const nativeEnd = "onscrollend" in document;
if (nativeEnd) document.addEventListener("scrollend", onRelease);
window.addEventListener("scroll", () => {
  if (reduced.matches) return;
  window.clearTimeout(settleTimer);
  const y = Math.max(0, scrollY - origin);
  if (settling && Math.abs(y - targetY) < 1) return;
  settling = undefined;
  if (y !== targetY) forward = y > targetY;
  targetY = y;
  schedule();
  if (!nativeEnd) onRelease();
}, { passive: true });
window.addEventListener("pageshow", event => {
  measure();
  // Khi tải lại giữa hai cảnh, trình duyệt có thể khôi phục đúng giữa vết xé.
  // Chỉ ghép nốt nếu liên kết trỏ vào một trong hai cảnh đang chuyển.
  if (event.persisted || reduced.matches || !location.hash ||
      (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type !== "reload") return;
  requestAnimationFrame(() => {
    if (reduced.matches || needsLayout || !stops.length) return;
    const chapter = stops.findLastIndex(stop => targetY >= stop);
    const progress = progressAt(chapter, targetY);
    const anchor = [...links].findIndex(link => link.hash === location.hash);
    if (progress > 0 && progress < 1 && (anchor === chapter || anchor === chapter + 1)) {
      window.scrollTo({ top: origin + stops[anchor]!, behavior: "instant" });
    }
  });
});
// Chờ ảnh mở đầu tải xong mới lấy phông cảnh đêm. Nếu cuộn sớm, draw sẽ yêu cầu ngay.
if (document.readyState === "complete") prepare(0);
else window.addEventListener("load", () => prepare(0), { once: true });
const observer = new ResizeObserver(measure);
observer.observe(hero.frame);
observer.observe(film);
for (const { body } of scenes) observer.observe(body);
cinema.addEventListener("click", schedule);
// Giữ đúng cảnh khi người xem đổi tùy chọn giảm chuyển động giữa chừng.
// Hai bố cục có độ dài khác nhau nên không thể giữ nguyên số pixel đã cuộn.
reduced.addEventListener("change", () => {
  interrupt();
  const positions = markers.map(marker => Math.abs(marker.getBoundingClientRect().top));
  const closest = markers[positions.indexOf(Math.min(...positions))]!;
  configure();
  closest.scrollIntoView({ block: "start", behavior: "instant" });
  measure();
});
configure();
