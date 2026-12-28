const root = document.documentElement;
const motion = matchMedia("(prefers-reduced-motion: no-preference)");
const valley = !!document.getElementById("downloads");
const destination = valley ? "/" : "/download/";

function finishArrival() {
  root.classList.remove("arriving", "returning");
}

// Hoàn tất khi nhân vật chạm vị trí cuối, kể cả khi người xem rời trang sớm.
if (root.classList.contains("arriving")) {
  const subject = document.querySelector(valley ? "#downloads .sky" : ".hero .whale img");
  subject?.addEventListener("animationend", event => {
    if (event.target === subject) finishArrival();
  });
}
window.addEventListener("pagehide", finishArrival);
window.setTimeout(finishArrival, 2300);

function preparePaper() {
  if (valley) {
    const scene = document.querySelector<HTMLElement>(".landscape")!;
    const { top, height } = scene.getBoundingClientRect();
    scene.style.setProperty("--valley-top", top + "px");
    scene.style.setProperty("--valley-height", height + "px");
    const balloon = document.querySelector(".valley [data-watch]")!;
    root.classList.toggle("balloon-visible", balloon.getBoundingClientRect().bottom > 0);
  }
  root.classList.add("departing");
}

function depart() {
  preparePaper();
  // Đảo thứ tự chụp để chân núi rời trước, đỉnh trời rời sau.
  const strips = document.querySelectorAll<HTMLElement>(valley ? ".landscape .ribbon" : ".frame.on:not([inert]) .piece");
  const captured = new Set<number>();
  for (const strip of strips) {
    if (!strip.getClientRects().length || getComputedStyle(strip).visibility === "hidden") continue;
    // Cảnh ngày và đêm có thể cùng hiện ở một vị trí xé khi đang cuộn.
    const index = Number(strip.style.getPropertyValue("--index"));
    if (captured.has(index)) continue;
    strip.style.viewTransitionName = "cut-" + (valley ? strips.length - 1 - index : index);
    captured.add(index);
  }
}

function reset() {
  root.classList.remove("departing", "manual-exit", "balloon-visible");
  for (const strip of document.querySelectorAll<HTMLElement>(".piece, .ribbon")) {
    strip.style.removeProperty("view-transition-name");
  }
}

window.addEventListener("pageshow", reset);
if (typeof CSSViewTransitionRule !== "undefined" && typeof PageSwapEvent !== "undefined") {
  window.addEventListener("pageswap", event => {
    if (!event.viewTransition) return;
    const url = event.activation?.entry.url;
    const target = url && new URL(url);
    if (!motion.matches || (target && (target.pathname !== destination || target.hash)) ||
        event.activation?.navigationType === "traverse") {
      event.viewTransition.skipTransition();
      return;
    }
    depart();
  });
} else {
  // Trình duyệt chưa thể giữ ảnh trang trước. Xé ngay trên DOM rồi sang cảnh mới.
  let transfer: number | undefined;
  window.addEventListener("pagehide", () => window.clearTimeout(transfer));
  document.addEventListener("click", event => {
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>(valley ? "a.brand" : "a[data-download]");
    if (!link || link.pathname !== destination || link.hash || event.defaultPrevented || event.button ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target || !motion.matches) return;
    event.preventDefault();
    if (root.classList.contains("departing")) return;
    preparePaper();
    root.classList.add("manual-exit");
    transfer = window.setTimeout(() => location.assign(link.href), 700);
    window.setTimeout(reset, 4000);
  });
}
