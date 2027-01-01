import { en, vi } from "./copy.ts";
import { parseEdit, type Command } from "./commands.ts";
import { openMedia } from "./import.ts";
import {
  constrain, duration, effects, fps, initialCut, makeClip, moveTitle, reorder, replaceClip,
  sequence, shotLength, shots, split, stamp, type Clip, type Cut, type Position,
} from "./model.ts";
import { CutPlayer, type Segment } from "./player.ts";
import { renderFrame } from "./render.ts";
import { timeline } from "./timeline.ts";
import { recordCut, recordingFormat } from "../record-cut.ts";

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const button = (id: string) => el<HTMLButtonElement>("#" + id);
const params = new URLSearchParams(location.search);
const video = el<HTMLVideoElement>(".viewer video");
const canvas = el<HTMLCanvasElement>(".viewer canvas");
const frame = el(".frame");
const handle = el<HTMLButtonElement>(".handle");
const input = el<HTMLInputElement>("#title-input");
const scrub = el<HTMLInputElement>("#scrub");
const viewer = el(".viewer");
const theater = el<HTMLDialogElement>("#theater");
const save = el<HTMLDialogElement>("#save");
const warning = el(".warning");
const elapsed = el("#elapsed");
const chat = el<HTMLTextAreaElement>("#chat-input");
const messages = el(".messages");
const workbench = el(".workbench");
const files = el<HTMLInputElement>("#file");
const search = el<HTMLInputElement>("#filter");
const stills = shots.map(({ file }, i) => {
  if (!i) return el<HTMLImageElement>(".poster");
  const img = new Image();
  img.src = `/reel/${file}.webp`;
  return img;
});
type Media = Awaited<ReturnType<typeof openMedia>> & { start: number };
const media: Media[] = shots.map(({ file, name }, i) => ({
  source: video, name, thumbnail: `/reel/${file}-thumb.webp`, start: i * shotLength, duration: shotLength, dispose() {},
}));

type Snapshot = { cut: Cut; time: number; raw: boolean };
function project(name: string, cut: Cut) {
  return { name, cut, original: cut, raw: false, time: Math.min(2, duration(sequence(cut)) / 2), before: [] as Snapshot[], after: [] as Snapshot[],
    log: [] as { user: string; answer: string; edited: boolean }[], brief: false, draft: "" };
}
const projects = [
  project("Beyond", initialCut(params)),
  project("Night run", { ...initialCut(), clips: [2, 0, 1].map(i => makeClip(i, 3)), mono: true }),
  project("In orbit", { ...initialCut(), clips: [3, 1, 0].map(i => makeClip(i, 3)), vertical: true }),
];
let current = projects[0]!;
current.brief = true;
let copy = (params.get("lang") ?? navigator.language).startsWith("vi") ? vi : en;
let cut = current.cut;
let raw = false;
let shot = 0;
let currentTitle: ReturnType<typeof renderFrame>;
let recording: AbortController | undefined;
let selectedTab = "project";
let panel = "chat";

const player = new CutPlayer({
  onFrame: showTime, onChange: syncPlay,
  onError: () => showWarning(video.error ? copy.unavailable : copy.playbackError),
});
const tracks = timeline({
  seek: jump, selectTitle: editTitle, move: moveClip, insert: addClip,
  trim: (index, length) => {
    const next = replaceClip(editable(), index, { length });
    commit(next, startOf(next, index) + Math.max(0, length - 1 / fps));
  },
});

function segments(): Segment[] {
  return sequence(cut, raw).map((clip, index) => {
    const item = media[clip.media]!;
    return { source: item.source, start: item.start + clip.start, length: clip.length, shot: index };
  });
}

function startOf(edit: Cut, index: number) {
  return duration(sequence(edit).slice(0, index));
}

// Sau khi cắt thủ công, giữ nguyên độ dài các đoạn đang thấy trên timeline.
function editable() {
  return { ...cut, clips: sequence(cut, raw), short: false };
}

function paint() {
  const source = player.current?.source;
  if (!source || recording || (save.open && !button("still").disabled)) return;
  const pending = source instanceof HTMLVideoElement && (source.error || source.readyState < 2 || source.seeking);
  const id = cut.clips[shot]!.media;
  const poster = stills[id];
  const image = pending ? (poster?.naturalWidth ? poster : el<HTMLImageElement>(`[data-media="${id}"] img`)) : source;
  if (!image || (image instanceof HTMLImageElement && !image.naturalWidth)) return;
  const draft = input === document.activeElement && input.value.trim();
  const preview = draft ? replaceClip(cut, shot, { title: draft }) : cut;
  currentTitle = renderFrame(canvas, image, shot, preview, raw);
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
  const clip = cut.clips[shot]!;
  const label = `${copy.shot} ${shot + 1}`;
  canvas.ariaLabel = raw || !cut.showTitles ? label : label + " — " + clip.title;
  handle.ariaLabel = clip.title + ". " + copy.move;
  input.value = clip.title;
  input.setCustomValidity("");
  el(".shot-name").textContent = label;
  document.querySelectorAll<HTMLElement>("[data-style]").forEach(node =>
    node.setAttribute("aria-pressed", String(clip.style === node.dataset.style)));
  document.querySelectorAll<HTMLElement>("[data-media]").forEach(node =>
    node.classList.toggle("active", Number(node.dataset.media) === clip.media));
  button("earlier").disabled = !shot;
  button("later").disabled = shot === cut.clips.length - 1;
  button("remove").disabled = cut.clips.length <= 1;
}

function showTime(segment: Segment, t: number) {
  if (recording) return;
  if (shot !== segment.shot) {
    shot = segment.shot;
    syncShot();
  }
  if (reference?.point) {
    const sameFrame = reference.index === shot && Math.abs(t - reference.time) < .5 / fps;
    path.style.visibility = sameFrame ? "" : "hidden";
    button("send-mark").hidden = !sameFrame || !button("attachment").hidden;
  }
  tracks.cursor(shot, t, player.playing);
  elapsed.textContent = stamp(t);
  scrub.valueAsNumber = t;
  scrub.style.setProperty("--played", 100 * t / player.duration + "%");
  const local = t - duration(sequence(cut, raw).slice(0, shot));
  button("split").disabled = local < 1 / fps || segment.length - local < 1 / fps - 1e-8;
  paint();
}

function jump(t: number) {
  player.pause();
  player.seek(t);
}

function syncPlay() {
  button("play").ariaLabel = player.playing ? copy.pause : copy.play;
  button("play").classList.toggle("playing", player.playing);
  button("play").disabled = !!video.error && segments().some(s => s.source === video);
}

function update(t = player.time) {
  const visible = sequence(cut, raw);
  const vertical = !raw && cut.vertical;
  frame.classList.toggle("tall", vertical);
  button("before").setAttribute("aria-pressed", String(raw));
  button("after").setAttribute("aria-pressed", String(!raw));
  button("ratio").textContent = vertical ? "9:16" : "16:9";
  button("ratio").title = vertical ? copy.wide : copy.vertical;
  button("undo").disabled = !current.before.length;
  button("redo").disabled = !current.after.length;
  button("visibility").setAttribute("aria-pressed", String(cut.showTitles));
  button("visibility").title = button("visibility").ariaLabel = cut.showTitles ? copy.hideTitles : copy.showTitles;
  const off = { short: "fullCut", vertical: "wide", mono: "color" } as const;
  for (const key of effects) {
    const node = el<HTMLButtonElement>(`[data-effect="${key}"]`);
    node.setAttribute("aria-pressed", String(cut[key]));
    const label = copy[cut[key] ? off[key] : key];
    node.querySelector("span")!.textContent = label;
    node.ariaLabel = node.title = label;
    const compact = { short: cut.short ? copy.restore : "10s", vertical: cut.vertical ? "16:9" : "9:16", mono: cut.mono ? copy.originalColors : copy.colorOff };
    node.dataset.compact = compact[key];
    node.hidden = key === "short" && duration(cut.clips) <= 10;
  }
  scrub.max = String(duration(visible));
  el("#length").textContent = " / " + stamp(duration(visible));
  tracks.build(visible, media, copy, raw || !cut.showTitles);
  shot = -1;
  player.setSegments(segments(), t);
  syncPlay();
  if (video.error) showWarning(button("play").disabled ? copy.unavailable : undefined);
}

function commit(next: Cut, time = player.time) {
  if (next === cut) return;
  current.before.push({ cut, time: player.time, raw });
  if (current.before.length > 60) current.before.shift();
  current.after.length = 0;
  cut = next;
  raw = false;
  clearMark();
  update(time);
  if (selectedTab !== "titles") renderMedia();
}

function historyStep(back: boolean) {
  const next = (back ? current.before : current.after).pop();
  if (!next) return false;
  (back ? current.after : current.before).push({ cut, time: player.time, raw });
  raw = next.raw;
  cut = next.cut;
  clearMark();
  update(next.time);
  renderMedia();
  return true;
}

function reset() {
  const original = current === projects[0] ? initialCut() : current.original;
  commit(original, Math.min(2, duration(sequence(original)) / 2));
}

function moveClip(from: number, to: number) {
  const next = reorder(cut, from, to);
  if (next !== cut) commit(next, startOf(next, to));
}

function fromMedia(id: number, item: Media) {
  const clip = makeClip(id, Math.min(item.duration, shotLength));
  if (id >= shots.length) clip.title = item.name.replace(/\.[^.]+$/, "").slice(0, 24) || copy.shot;
  return clip;
}

function addClip(id: number, index: number) {
  const item = media[id];
  if (!item || !Number.isInteger(index)) return;
  const edit = editable();
  const clip = fromMedia(id, item);
  const next = { ...edit, clips: edit.clips.toSpliced(index, 0, clip) };
  commit(next, startOf(next, index));
}

button("undo").onclick = () => historyStep(true);
button("redo").onclick = () => historyStep(false);
button("reset").onclick = reset;
button("earlier").onclick = () => moveClip(shot, shot - 1);
button("later").onclick = () => moveClip(shot, shot + 1);
button("remove").onclick = () => {
  if (cut.clips.length < 2) return;
  const edit = editable();
  const next = { ...edit, clips: edit.clips.toSpliced(shot, 1) };
  commit(next, startOf(next, Math.min(shot, next.clips.length - 1)));
};
button("split").onclick = () => {
  const next = split(editable(), player.time);
  if (next) commit(next, startOf(next, shot + 1));
};
button("visibility").onclick = () => commit({ ...cut, showTitles: !cut.showTitles });
button("ratio").onclick = () => {
  if (raw && cut.vertical) button("after").click();
  else commit({ ...cut, vertical: !cut.vertical });
};
function compare(original: boolean) {
  const index = shot;
  const offset = player.time - duration(sequence(cut, raw).slice(0, index));
  raw = original;
  clearMark();
  const visible = sequence(cut, raw);
  update(duration(visible.slice(0, index)) + Math.min(offset, Math.max(0, visible[index]!.length - 1 / fps)));
}
button("before").onclick = () => compare(true);
button("after").onclick = () => compare(false);

function editTitle(index = shot) {
  player.pause();
  if (theater.open) return theater.close("edit");
  if (raw) compare(false);
  if (index !== shot) jump(startOf(cut, index));
  if (!cut.showTitles) button("visibility").click();
  showTab("titles");
  input.focus();
  input.select();
}

input.onfocus = () => player.pause();
input.oninput = () => {
  input.setCustomValidity(input.value.trim() ? "" : copy.empty);
  paint();
};
function applyTitle() {
  const title = input.value.trim();
  if (!title || title === cut.clips[shot]!.title) return;
  commit(replaceClip({ ...cut, showTitles: true }, shot, { title }));
}
input.onchange = applyTitle;
el<HTMLFormElement>("#rename").onsubmit = event => {
  event.preventDefault();
  applyTitle();
  input.blur();
};
document.querySelectorAll<HTMLElement>("[data-style]").forEach(node => {
  node.onclick = () => commit(replaceClip({ ...cut, showTitles: true }, shot, { style: node.dataset.style as Clip["style"] }));
});

// Chỉ ghi một thao tác hoàn tác cho mỗi lần kéo, kể cả trên màn hình cảm ứng.
handle.onpointerdown = event => {
  if (!currentTitle || !event.isPrimary || event.button !== 0) return;
  const origin = currentTitle;
  const start = cut;
  const bounds = canvas.getBoundingClientRect();
  player.pause();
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
    commit(moved);
  };
};
handle.onclick = event => { if (!event.detail) editTitle(); };
handle.ondblclick = () => editTitle();
handle.onkeydown = event => {
  if (!currentTitle || !event.key.startsWith("Arrow")) return;
  event.preventDefault();
  player.pause();
  const delta = event.shiftKey ? .05 : .01;
  const { x, y, width } = currentTitle;
  const point = {
    x: x + (event.key === "ArrowLeft" ? -delta : event.key === "ArrowRight" ? delta : 0),
    y: y + (event.key === "ArrowUp" ? -delta : event.key === "ArrowDown" ? delta : 0),
  };
  commit(moveTitle(cut, shot, constrain(point, width)));
};

function showWarning(message?: string) {
  warning.hidden = !message;
  warning.querySelector("span")!.textContent = message ?? "";
  button("retry").hidden = message === copy.load;
}

video.onwaiting = () => { if (!recording && player.playing) showWarning(copy.load); };
video.oncanplay = () => showWarning();
video.onerror = () => {
  syncPlay();
  if (button("play").disabled) showWarning(copy.unavailable);
  paint();
  if (save.open && !recording) saveOptions();
};
button("retry").onclick = () => {
  showWarning(copy.load);
  video.load();
  update();
};
button("play").onclick = () => player.playing ? player.pause() : player.play();
function step(by: number) {
  const clips = sequence(cut, raw);
  jump(duration(clips.slice(0, (shot + by + clips.length) % clips.length)));
}
button("previous").onclick = () => step(-1);
button("next").onclick = () => step(1);
scrub.oninput = () => jump(scrub.valueAsNumber);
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
  el(".media-pane").before(viewer);
  button("expand").ariaLabel = copy.expand;
  // WebKit chỉ gỡ trạng thái inert khỏi trang sau khi dialog đóng hẳn.
  requestAnimationFrame(() => {
    if (theater.returnValue === "edit") editTitle();
    else if (theater.returnValue === "chat") chat.focus();
    else button("expand").focus({ preventScroll: true });
  });
};

document.addEventListener("keydown", event => {
  if (save.open || event.target === input || event.target === chat || event.target === search || event.defaultPrevented) return;
  if (event.key === "Escape") {
    if (!el("#examples").hidden) return examples(false);
    clearMark();
    if (!theater.open) dismissSidebar();
  }
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key.toLowerCase() === "z") {
    event.preventDefault();
    historyStep(!event.shiftKey);
  } else if (mod && event.key.toLowerCase() === "b") {
    event.preventDefault();
    button("split").click();
  } else if (!mod && !event.altKey) {
    if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      button("play").click();
    }
    if (event.key === "," || event.key === ".") jump(player.time + (event.key === "," ? -1 : 1) / fps);
    if (event.key === "d") setTool("draw");
    if (event.key === "c") setTool("comment");
    if (event.key === "v") setTool("select");
  }
});

// Ghim một khung hoặc vẽ lên bản xem trước. Dấu này không đi vào canvas xuất phim.
const sketch = document.querySelector<SVGSVGElement>(".sketch")!;
const path = sketch.querySelector("path")!;
const tools = ["select", "comment", "draw"] as const;
let reference: { index: number; time: number; point?: Position } | undefined;

function setTool(tool: typeof tools[number]) {
  if (tool !== "select") {
    player.pause();
    if (raw) compare(false);
  }
  frame.dataset.tool = tool;
  for (const key of tools) button(key).setAttribute("aria-pressed", String(key === tool));
}

function clearMark() {
  reference = undefined;
  path.removeAttribute("d");
  path.style.visibility = "";
  button("attachment").hidden = true;
  button("send-mark").hidden = true;
  setTool("select");
}

for (const tool of tools) button(tool).onclick = () => {
  clearMark();
  setTool(tool);
};

sketch.onpointerdown = event => {
  if (!event.isPrimary || event.button !== 0) return;
  player.pause();
  path.style.visibility = "";
  const bounds = sketch.getBoundingClientRect();
  const points: Position[] = [];
  sketch.setPointerCapture(event.pointerId);
  const add = (e: PointerEvent) => {
    const x = Math.min(1, Math.max(0, (e.clientX - bounds.left) / bounds.width));
    const y = Math.min(1, Math.max(0, (e.clientY - bounds.top) / bounds.height));
    if (frame.dataset.tool === "comment") points.length = 0;
    points.push({ x, y });
    const d = points.map(p => `${p.x * 100} ${p.y * 100}`).join(" L");
    path.setAttribute("d", points.length > 1 ? "M" + d : `M${d}m-2 0h4m-2 -3v6`);
  };
  add(event);
  sketch.onpointermove = add;
  sketch.onlostpointercapture = () => {
    sketch.onpointermove = null;
    const center = (key: keyof Position) => {
      const coords = points.map(point => point[key]);
      return (Math.min(...coords) + Math.max(...coords)) / 2;
    };
    reference = { index: shot, time: player.time, point: { x: center("x"), y: center("y") } };
    button("send-mark").hidden = false;
  };
};

function attach() {
  player.pause();
  if (theater.open) theater.close("chat");
  examples(false);
  if (!reference?.point || reference.index !== shot || Math.abs(reference.time - player.time) >= .5 / fps) {
    clearMark();
    reference = { index: shot, time: player.time };
  }
  const thumb = el<HTMLCanvasElement>("#attachment canvas");
  thumb.width = Math.round(thumb.height * canvas.width / canvas.height);
  thumb.getContext("2d")!.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  setTool("select");
  showPanel("chat");
  button("send-mark").hidden = true;
  button("attachment").hidden = false;
  el("#attachment span").textContent = `${copy.shot} ${reference.index + 1} / ${stamp(reference.time)}`;
  if (reference.point) chat.value = copy.mark;
  else if (chat.value === copy.start) chat.value = "";
  messages.scrollTop = messages.scrollHeight;
  chat.focus();
}
button("attachment").onclick = clearMark;
button("reference").onclick = button("attach").onclick = button("send-mark").onclick = attach;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

function renderChat() {
  messages.replaceChildren();
  if (current.brief) {
    const brief = node("div");
    brief.className = "brief";
    const sources = node("div");
    sources.className = "sources";
    for (const clip of current.original.clips.slice(0, 4)) {
      const image = node("img");
      image.src = media[clip.media]!.thumbnail;
      image.alt = "";
      sources.append(image);
    }
    brief.append(sources, node("p", copy.request));
    messages.append(brief);
  }
  const lines = [...current.log];
  if (current.brief || !lines.length) {
    const answer = !current.brief ? copy.reply : chat.value === copy.start ? copy.tip : copy.newCut;
    lines.unshift({ user: "", answer, edited: false });
  }
  for (const entry of lines) {
    const { user, answer } = entry;
    if (user) {
      const bubble = node("p", user);
      bubble.className = "brief";
      messages.append(bubble);
    }
    const response = node("div");
    response.className = "answer";
    const logo = node("img");
    logo.src = "/logo.svg";
    logo.alt = "";
    const byline = node("strong", copy.agent);
    byline.prepend(logo);
    response.append(byline, node("p", answer));
    if (entry.edited && entry === lines.at(-1)) {
      const replay = node("button", copy.replay);
      replay.type = "button";
      replay.className = "replay";
      replay.onclick = () => {
        if (raw) compare(false);
        jump(0);
        button("play").click();
        if (viewer.getBoundingClientRect().top < 0) viewer.scrollIntoView({ block: "start" });
      };
      response.append(replay);
    }
    messages.append(response);
  }
  messages.scrollTop = messages.scrollHeight;
}

function respond(user: string, answer: string, edited = false) {
  current.log.push({ user, answer, edited });
  if (current.log.length > 24) current.log.shift();
  renderChat();
}

function send(text: string, commands = parseEdit(text)) {
  if (!text) return;
  const first = commands[0]?.type;
  if (!first) return respond(text, copy.unsupportedEdit);
  if (first === "undo" || first === "redo") {
    const changed = historyStep(first === "undo");
    return respond(text, changed ? (first === "undo" ? copy.undone : copy.redone) : copy.noChange);
  }
  if (first === "reset") {
    reset();
    return respond(text, copy.newCut);
  }
  const cutBefore = cut;
  let next = cut;
  let index = reference?.index ?? shot;
  let target = reference?.time ?? player.time;
  const notes: string[] = [];
  for (const command of commands) {
    switch (command.type) {
      case "first":
      case "last": {
        const from = next.clips.findIndex(c => c.media === command.shot);
        if (from < 0) return respond(text, copy.searchEmpty);
        index = command.type === "first" ? 0 : next.clips.length - 1;
        next = reorder(next, from, index);
        target = 0;
        notes.push((command.type === "first" ? copy.opener : copy.closer).replace("{name}", media[command.shot]!.name));
        break;
      }
      case "place":
      case "move": {
        const point = command.type === "move" ? command : reference?.point;
        if (!point) return respond(text, copy.markHelp);
        next = moveTitle({ ...next, showTitles: true }, index, { x: point.x, y: point.y });
        notes.push(copy.moved);
        break;
      }
      case "title":
        next = replaceClip({ ...next, showTitles: true }, index, { title: command.text });
        notes.push(copy.renamed.replace("{title}", () => command.text));
        break;
      case "hideTitles":
      case "showTitles":
        next = { ...next, showTitles: command.type === "showTitles" };
        notes.push(next.showTitles ? copy.shown : copy.hidden);
        break;
      case "mono":
      case "vertical":
      case "short":
        if (command.type === "short" && command.enabled && duration(next.clips) <= 10) break;
        next = { ...next, [command.type]: command.enabled };
        if (command.type === "mono") notes.push(command.enabled ? copy.noir : copy.restored);
        break;
    }
  }
  if (JSON.stringify(next) === JSON.stringify(cut)) return respond(text, copy.same);
  const offset = target === 0 ? 0 : Math.max(0, target - duration(sequence(cut, raw).slice(0, index)));
  const visible = sequence(next);
  commit(next, startOf(next, index) + Math.min(offset, Math.max(0, visible[index]!.length - 1 / fps)));
  if (next.vertical !== cutBefore.vertical || next.short !== cutBefore.short) {
    const seconds = duration(visible).toLocaleString(copy === vi ? "vi" : "en", { maximumFractionDigits: 2 });
    notes.push(copy.format.replace("{ratio}", next.vertical ? "9:16" : "16:9").replace("{seconds}", seconds));
  }
  respond(text, notes.join(" "), true);
}

el<HTMLFormElement>("#chat-form").onsubmit = event => {
  event.preventDefault();
  const text = chat.value.trim();
  if (text === "#" || !text) return examples(true);
  examples(false);
  chat.value = "";
  chat.blur();
  send(text);
};
chat.onfocus = () => {
  if (chat.value === copy.start) chat.select();
};
chat.oninput = () => {
  if (chat.value === "@") {
    chat.value = "";
    attach();
  } else examples(chat.value === "#");
};
chat.onkeydown = event => {
  if (event.key === "Escape") examples(false);
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    button("send").click();
  }
};
for (const key of effects) {
  const node = el(`[data-effect="${key}"]`);
  node.onclick = () => {
    const action: Command = { type: key, enabled: !cut[key] };
    if (chat.value === copy.start) chat.value = "";
    send(node.textContent!.trim(), [action]);
  };
}
button("clear").onclick = () => {
  examples(false);
  current.brief = false;
  current.log = [];
  chat.value = "";
  clearMark();
  renderChat();
  chat.focus();
};
el(".simulation").onclick = () => respond("", copy.demoHint);
function examples(open: boolean) {
  const list = el("#examples");
  if (open === !list.hidden) return;
  list.hidden = !open;
  button("suggest").ariaExpanded = String(open);
  if (!open) {
    if (chat.value === "#") chat.value = "";
    return;
  }
  const samples = [
    cut.clips.some(c => c.media === 3) && duration(cut.clips) >= 10 ? copy.start : cut.vertical ? copy.wide : copy.vertical,
    copy.sampleTitle,
    cut.clips.some(c => c.media === 2) ? copy.sampleOrder : cut.mono ? copy.color : copy.mono,
    cut.showTitles ? copy.hideTitles : copy.showTitles,
  ];
  list.querySelectorAll<HTMLButtonElement>(".example").forEach((example, index) => {
    const text = samples[index]!;
    example.querySelector("span")!.textContent = text;
    example.onclick = () => {
      examples(false);
      chat.value = text;
      chat.focus();
      chat.setSelectionRange(text.length, text.length);
    };
  });
}
button("suggest").onclick = () => examples(!!el("#examples").hidden);
button("close-examples").onclick = () => { examples(false); chat.focus(); };
document.addEventListener("pointerdown", event => {
  const target = event.target as Element;
  if (!target.closest("#examples,#chat-form")) examples(false);
  if (!target.closest("#sidebar,#project-name,#workspace")) dismissSidebar();
});

function showPanel(name: string) {
  panel = name;
  workbench.dataset.panel = name;
  document.querySelectorAll<HTMLElement>("button[data-panel]").forEach(tab =>
    tab.setAttribute("aria-pressed", String(tab.dataset.panel === name)));
  if (name === "chat") messages.scrollTop = messages.scrollHeight;
}
function showTab(name: string) {
  selectedTab = name;
  el("#assets").hidden = name === "titles";
  el("#inspector").hidden = name !== "titles";
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach(tab =>
    tab.setAttribute("aria-pressed", String(tab.dataset.tab === name)));
  showPanel(name === "titles" ? "titles" : "media");
  renderMedia();
}
document.querySelectorAll<HTMLElement>("[data-tab]").forEach(tab => {
  tab.onclick = () => showTab(tab.dataset.tab!);
});
document.querySelectorAll<HTMLElement>("button[data-panel]").forEach(tab => {
  tab.onclick = () => {
    if (tab.dataset.panel === "chat") showPanel("chat");
    else showTab(tab.dataset.panel === "media" ? "project" : "titles");
  };
});

function renderMedia() {
  const grid = el("#items");
  grid.replaceChildren();
  const query = search.value.trim().toLowerCase();
  media.forEach((item, i) => {
    const index = cut.clips.findIndex(c => c.media === i);
    if (selectedTab === "project" && index === -1) return;
    if (!item.name.toLowerCase().includes(query)) return;
    const tile = node("div");
    tile.dataset.media = String(i);
    tile.classList.toggle("active", cut.clips[shot]?.media === i);
    tile.draggable = true;
    tile.ondragstart = event => {
      if (!event.dataTransfer) return;
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData("application/x-emotion-media", String(i));
    };
    const thumb = node("button");
    thumb.type = "button";
    thumb.title = item.name;
    const img = node("img");
    img.src = item.thumbnail;
    img.draggable = false;
    img.alt = "";
    const time = node("small", stamp(Math.min(shotLength, item.duration)).slice(0, 5));
    thumb.append(img, node("span", item.name), time);
    thumb.onclick = () => index === -1 ? addClip(i, cut.clips.length) : jump(duration(sequence(cut, raw).slice(0, index)));
    const add = node("button", "+");
    add.type = "button";
    add.title = add.ariaLabel = copy.add + " — " + item.name;
    add.onclick = () => addClip(i, cut.clips.length);
    tile.append(thumb, add);
    grid.append(tile);
  });
  el("#count").textContent = grid.childElementCount ? `${grid.childElementCount} ${copy.files}` : copy.searchEmpty;
}
search.oninput = renderMedia;

let importing = false;
async function importFiles(list: File[], newProject: boolean) {
  if (!list.length || importing || save.open || recording) return;
  player.pause();
  importing = true;
  button("export").disabled = true;
  button("new-project").disabled = true;
  el("#projects").inert = true;
  search.value = "";
  showTab("library");
  el("#notice").textContent = copy.working;
  const added: Clip[] = [];
  for (const file of list) {
    try {
      const asset = await openMedia(file);
      const item = { ...asset, start: 0 };
      added.push(fromMedia(media.length, item));
      media.push(item);
    } catch { /* Báo tệp bị bỏ qua sau khi mở xong cả nhóm. */ }
  }
  importing = false;
  button("export").disabled = false;
  button("new-project").disabled = false;
  el("#projects").inert = false;
  el("#notice").textContent = added.length === list.length ? "" : copy.invalid;
  if (!added.length) return;
  if (newProject) {
    const name = media[added[0]!.media]!.name.replace(/\.[^.]+$/, "");
    projects.push(project(name, { ...initialCut(), clips: added }));
    switchProject(projects.at(-1)!);
  } else {
    const edit = editable();
    commit({ ...edit, clips: edit.clips.concat(added) }, duration(edit.clips));
    renderMedia();
  }
}
function pickFiles(newProject: boolean) {
  files.value = "";
  files.onchange = () => void importFiles(Array.from(files.files ?? []), newProject);
  files.click();
}
for (const key of ["open-files", "drop", "upload", "add-media"]) button(key).onclick = () => pickFiles(false);
workbench.ondragover = event => {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
};
workbench.ondrop = event => {
  if (!event.dataTransfer?.files.length) return;
  event.preventDefault();
  void importFiles([...event.dataTransfer.files], false);
};
window.addEventListener("pagehide", event => {
  if (!event.persisted) for (const item of media) item.dispose();
});

function sidebar(open: boolean) {
  el("#workspace").hidden = !open;
  button("sidebar").ariaExpanded = String(open);
}
function listProjects() {
  el("#project-name span").textContent = current.name;
  el("#projects").replaceChildren(...projects.map(p => {
    const b = node("button");
    b.type = "button";
    const img = node("img");
    img.src = media[p.cut.clips[0]!.media]!.thumbnail;
    img.alt = "";
    b.append(img, node("span", p.name));
    b.setAttribute("aria-pressed", String(p === current));
    b.onclick = () => switchProject(p);
    return b;
  }));
}
function switchProject(p: typeof current) {
  current.cut = cut;
  current.time = player.time;
  current.raw = raw;
  current.draft = chat.value;
  current = p;
  cut = current.cut;
  raw = current.raw;
  search.value = "";
  clearMark();
  chat.value = p.draft;
  update(p.time);
  showTab("project");
  showPanel("chat");
  listProjects();
  renderChat();
  dismissSidebar();
}
button("sidebar").onclick = button("project-name").onclick = () => sidebar(!!el("#workspace").hidden);
function dismissSidebar() {
  if (innerWidth < 1280 && !el("#workspace").hidden) sidebar(false);
}
matchMedia("(max-width: 1279px)").addEventListener("change", dismissSidebar);
button("new-project").onclick = () => { dismissSidebar(); pickFiles(true); };
button("browse").onclick = () => { showTab("library"); dismissSidebar(); };
button("edit-text").onclick = () => { dismissSidebar(); editTitle(); };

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
  const source = player.current?.source;
  const waiting = !!canvas.hidden || (source instanceof HTMLVideoElement && !source.error && (source.seeking || source.readyState < 2) && !recording);
  button("still").disabled = button("render").disabled = waiting;
}

function saveOptions() {
  refreshStill();
  const canRecord = !!format && !segments().some(s => s.source instanceof HTMLVideoElement && s.source.error);
  button("render").hidden = !canRecord;
  button("render").textContent = `${copy.saveVideo} (${format?.toUpperCase()})`;
  button("still").hidden = false;
  button("cancel").hidden = true;
  progress.hidden = true;
  message.textContent = canRecord ? "" : copy.videoOnly;
}

button("export").onclick = () => {
  player.pause();
  if (raw) button("after").click();
  paint();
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
  const resume = player.time;
  const exportCut = cut;
  progress.hidden = false;
  progress.value = 0;
  message.textContent = copy.rendering;
  button("render").hidden = true;
  button("still").hidden = true;
  button("cancel").hidden = false;
  button("cancel").focus();
  try {
    const blob = await recordCut({
      segments: segments(), canvas: output, signal: controller.signal,
      paint: segment => renderFrame(output, segment.source, segment.shot, exportCut),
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
  player.pause();
});

function translate() {
  const previousPanel = panel;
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
  chat.placeholder = copy.ask;
  search.placeholder = copy.filter;
  if (chat.value === vi.start || chat.value === en.start) chat.value = copy.start;
  update(current === projects[0] && !player.current ? current.time : player.time);
  listProjects();
  showTab(selectedTab);
  showPanel(previousPanel);
  renderChat();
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
sidebar(innerWidth >= 1280);
setTool("select");
chat.value = copy.start;
translate();
