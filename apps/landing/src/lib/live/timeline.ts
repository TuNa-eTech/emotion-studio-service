import type { en } from "./copy.ts";
import { duration, fps, shotLength, shots, stamp, type Clip } from "./model.ts";

type Media = { name: string; thumbnail: string; duration: number };
type Actions = {
  seek: (time: number) => void;
  selectTitle: (index: number) => void;
  move: (from: number, to: number) => void;
  trim: (index: number, length: number) => void;
  insert: (media: number, index: number) => void;
};

export function timeline(actions: Actions) {
  const scroll = document.querySelector<HTMLElement>(".track-scroll")!;
  const sequence = scroll.querySelector<HTMLElement>(".sequence")!;
  const ruler = sequence.querySelector<HTMLElement>(".ruler")!;
  const titles = sequence.querySelector<HTMLElement>(".title-row")!;
  const strip = sequence.querySelector<HTMLElement>(".strip")!;
  const marker = sequence.querySelector<HTMLElement>(".playhead")!;
  const seek = document.querySelector<HTMLInputElement>("#seek")!;
  const zoom = document.querySelector<HTMLInputElement>("#zoom")!;
  const total = document.querySelector<HTMLElement>("#total")!;
  const transfer = "application/x-emotion-media";
  let seconds = 0;
  let active = -1;
  let mediaCount = 0;
  let hint: Element | undefined;

  function scale() {
    const factor = zoom.valueAsNumber;
    sequence.style.width = factor * 100 + "%";
    sequence.style.minWidth = strip.childElementCount * 56 * factor + "px";
    ruler.replaceChildren();
    if (!seconds) return;
    const unit = seconds / Math.max(2, Math.floor(sequence.clientWidth / 62));
    const step = [.25, .5, 1, 2, 5, 10, 15, 30, 60].find(n => n >= unit) ?? Math.ceil(unit);
    ruler.style.position = "relative";
    function tick(time: number) {
      const label = document.createElement("span");
      label.style.position = "absolute";
      label.style.left = 100 * time / seconds + "%";
      label.textContent = Number.isInteger(time) && step >= 1 ? stamp(time).slice(0, 5) : Number(time.toFixed(2)) + "s";
      ruler.append(label);
    }
    for (let t = 0; t < seconds - unit / 2; t += step) tick(t);
    tick(seconds);
  }
  zoom.oninput = () => {
    const x = seek.valueAsNumber / (seconds || 1);
    scale();
    scroll.scrollLeft = x * sequence.clientWidth - scroll.clientWidth / 2;
  };
  new ResizeObserver(scale).observe(scroll);
  seek.oninput = () => actions.seek(seek.valueAsNumber);

  function indicate(index = -1, after = false) {
    hint?.classList.remove("drop-before", "drop-after");
    hint = strip.children[index];
    hint?.classList.add(after ? "drop-after" : "drop-before");
  }

  function at(x: number) {
    const local = x - strip.getBoundingClientRect().left;
    const index = [...strip.children].findIndex(child => {
      const clip = child as HTMLElement;
      return local < clip.offsetLeft + clip.offsetWidth;
    });
    return index < 0 ? strip.childElementCount - 1 : index;
  }

  // Kéo từ kho tư liệu thì chèn vào khe gần nhất. Kéo trên dòng phim thì đổi thứ tự.
  scroll.ondragover = event => {
    if (!event.dataTransfer?.types.includes(transfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const index = at(event.clientX);
    const bounds = strip.children[index]?.getBoundingClientRect();
    indicate(index, bounds && event.clientX > bounds.left + bounds.width / 2);
  };
  scroll.ondragleave = event => {
    if (!scroll.contains(event.relatedTarget as Node | null)) indicate();
  };
  scroll.ondrop = event => {
    const data = event.dataTransfer?.getData(transfer);
    if (!data || !/^\d+$/.test(data) || Number(data) >= mediaCount) return;
    event.preventDefault();
    const index = at(event.clientX);
    const bounds = strip.children[index]?.getBoundingClientRect();
    indicate();
    actions.insert(Number(data), !bounds || event.clientX > bounds.left + bounds.width / 2 ? index + 1 : index);
  };

  function wire(node: HTMLButtonElement, index: number, clip: Clip, start: number, max: number) {
    const name = node.querySelector("span")!;
    const clamp = (length: number) => Math.min(max, Math.max(.25, Math.round(length * fps) / fps));
    let dragged = false;
    node.onclick = event => {
      if (event.detail && dragged) return;
      const { left, width } = node.getBoundingClientRect();
      const ratio = event.detail ? Math.max(0, Math.min(.9999, (event.clientX - left) / width)) : 0;
      actions.seek(start + clip.length * ratio);
    };
    node.onkeydown = event => {
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step || !(event.shiftKey || event.altKey)) return;
      event.preventDefault();
      if (event.shiftKey) actions.trim(index, clamp(clip.length + step * .25));
      else actions.move(index, index + step);
      const target = !event.shiftKey && strip.children[index + step] ? index + step : index;
      (strip.children[target] as HTMLElement | undefined)?.focus();
    };
    node.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      dragged = false;
      const trimming = index === active && (event.target as Element).classList.contains("grip");
      const width = strip.clientWidth;
      const left = scroll.scrollLeft;
      const originalName = name.textContent;
      let cancelled = false;
      let target = index;
      let length = clip.length;
      node.setPointerCapture(event.pointerId);
      node.onpointermove = move => {
        if (move.pointerId !== event.pointerId) return;
        const dx = move.clientX - event.clientX + scroll.scrollLeft - left;
        if (!dragged && Math.abs(dx) < 4) return;
        dragged = true;
        node.classList.add(trimming ? "trimming" : "dragging");
        if (trimming) {
          length = clamp(clip.length + dx * seconds / width);
          name.textContent = Number(length.toFixed(2)) + "s";
          node.style.flexGrow = String(length * fps);
          (titles.children[index] as HTMLElement).style.flexGrow = String(length * fps);
        } else {
          node.style.transform = "translateX(" + dx + "px)";
          target = at(move.clientX);
          indicate(target === index ? -1 : target, target > index);
        }
      };
      node.onpointercancel = () => { cancelled = true; };
      node.onlostpointercapture = lost => {
        node.onpointermove = null;
        node.style.transform = "";
        node.classList.remove("dragging", "trimming");
        indicate();
        if (!dragged || !node.isConnected) return;
        name.textContent = originalName;
        node.style.flexGrow = String(clip.length * fps);
        (titles.children[index] as HTMLElement).style.flexGrow = String(clip.length * fps);
        if (cancelled || lost.pointerId !== event.pointerId) return;
        if (trimming && length !== clip.length) actions.trim(index, length);
        if (!trimming && target !== index) actions.move(index, target);
      };
    };
  }

  function build(clips: Clip[], media: Media[], copy: typeof en, raw: boolean) {
    seconds = duration(clips);
    mediaCount = media.length;
    active = -1;
    total.textContent = stamp(seconds);
    seek.max = String(seconds);
    seek.disabled = !seconds;
    titles.classList.toggle("inactive", raw);
    titles.replaceChildren();
    strip.replaceChildren();
    let start = 0;
    clips.forEach((clip, index) => {
      function item(row: HTMLElement, text: string, description: string) {
        const node = document.createElement("button");
        node.type = "button";
        node.dataset.index = String(index);
        node.style.flex = clip.length * fps + " 1 0px";
        const label = document.createElement("span");
        label.textContent = text;
        node.title = description;
        node.ariaLabel = `${copy.shot} ${index + 1}, ${text}, ${description}`;
        node.append(label);
        row.append(node);
        return node;
      }
      const asset = media[clip.media]!;
      item(titles, clip.title, copy.rename).onclick = () => actions.selectTitle(index);
      const node = item(strip, asset.name, `${stamp(clip.length)} — ${copy.rearrange}`);
      node.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight Shift+ArrowLeft Shift+ArrowRight");
      const thumbnail = "url(" + JSON.stringify(asset.thumbnail) + ")";
      node.style.setProperty("--thumb", thumbnail);
      if (clip.media < shots.length) {
        const x = clip.length < shotLength ? 100 * clip.start / (shotLength - clip.length) : 0;
        node.style.backgroundImage = "url(/reel/filmstrip.webp)";
        node.style.backgroundSize = `${100 * shotLength / clip.length}% 400%`;
        node.style.backgroundPosition = `${x}% ${100 * clip.media / (shots.length - 1)}%`;
      } else {
        node.style.backgroundImage = thumbnail;
        node.style.backgroundSize = "auto 100%";
        node.style.backgroundPosition = "left center";
      }
      const grip = document.createElement("i");
      grip.className = "grip";
      grip.title = copy.trim;
      node.append(grip);
      wire(node, index, clip, start, asset.duration - clip.start);
      start += clip.length;
    });
    scale();
  }

  function cursor(index: number, time: number, playing: boolean) {
    const fraction = time / (seconds || 1);
    seek.valueAsNumber = time;
    marker.style.transform = `translateX(${100 * fraction}cqw)`;
    if (playing || active !== index) {
      const x = fraction * sequence.clientWidth;
      if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth) {
        scroll.scrollLeft = x - scroll.clientWidth / 3;
      }
    }
    if (active === index) return;
    for (const row of [titles, strip]) {
      row.children[active]?.classList.remove("active");
      row.children[active]?.removeAttribute("aria-current");
      row.children[index]?.classList.add("active");
      row.children[index]?.setAttribute("aria-current", "true");
    }
    active = index;
  }
  return { build, cursor };
}
