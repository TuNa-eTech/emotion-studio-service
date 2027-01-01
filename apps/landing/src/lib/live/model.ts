export const shots = [
  { file: "sun", title: "Beyond", focus: .79, name: "Sunset" },
  { file: "peak", title: "Crossing", focus: .91, name: "Fjord" },
  { file: "drive", title: "Escape", focus: .78, name: "Night drive" },
  { file: "orbit", title: "Beyond", focus: .78, name: "Orbit" },
];

export const shotLength = 5;
export const fps = 24;
export const effects = ["short", "vertical", "mono"] as const;
export const styles = ["cinema", "clean", "serif", "label"] as const;
export type Position = { x: number; y: number };
export type Clip = {
  media: number;
  start: number;
  length: number;
  title: string;
  wide: Position;
  portrait: Position;
  style: typeof styles[number];
};
export type Cut = Record<typeof effects[number], boolean> & {
  clips: Clip[];
  showTitles: boolean;
};

export function makeClip(media: number, length = shotLength): Clip {
  return {
    media, start: 0, length, title: shots[media]?.title ?? "Beyond",
    wide: { x: .285, y: .48 }, portrait: { x: .5, y: .74 }, style: "cinema",
  };
}

export function initialCut(params = new URLSearchParams()): Cut {
  return {
    short: params.has("short"), vertical: params.has("vertical"), mono: params.has("mono"),
    showTitles: true, clips: shots.map((_, i) => makeClip(i)),
  };
}

export function duration(clips: Clip[]) {
  return clips.reduce((sum, c) => sum + c.length, 0);
}

// Giữ tốc độ phát, lấy một phần mỗi cảnh. Bản gốc vẫn còn để so sánh hoặc khôi phục.
export function sequence(cut: Cut, raw = false) {
  const total = duration(cut.clips);
  if (raw || !cut.short || total <= 10) return cut.clips;
  return cut.clips.map(c => ({ ...c, length: c.length * 10 / total }));
}

export function shotAt(clips: Clip[], time: number) {
  let end = 0;
  for (const [index, clip] of clips.entries()) {
    end += clip.length;
    if (time < end) return index;
  }
  return clips.length - 1;
}

export function replaceClip(cut: Cut, index: number, patch: Partial<Clip>): Cut {
  return { ...cut, clips: cut.clips.with(index, { ...cut.clips[index]!, ...patch }) };
}

export function reorder(cut: Cut, from: number, to: number): Cut {
  if (from === to || Math.min(from, to) < 0 || Math.max(from, to) >= cut.clips.length) return cut;
  const clips = [...cut.clips];
  clips.splice(to, 0, ...clips.splice(from, 1));
  return { ...cut, clips };
}

export function split(cut: Cut, time: number): Cut | null {
  const clips = sequence(cut);
  const index = shotAt(clips, time);
  const source = clips[index]!;
  const length = Math.round((time - duration(clips.slice(0, index))) * fps) / fps;
  if (!source || length < 1 / fps || source.length - length < 1 / fps - 1e-8) return null;
  return { ...cut, short: false, clips: clips.toSpliced(index, 1,
    { ...source, length }, { ...source, start: source.start + length, length: source.length - length }) };
}

export function stamp(time: number) {
  const frames = Math.floor(time * fps + 1e-6);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(frames / fps / 60))}:${two(Math.floor(frames / fps) % 60)}:${two(frames % fps)}`;
}

export function constrain(position: Position, width: number): Position {
  const edge = Math.min(.5, width / 2 + .035);
  return {
    x: Math.min(1 - edge, Math.max(edge, position.x)),
    y: Math.min(.88, Math.max(.12, position.y)),
  };
}

export function moveTitle(cut: Cut, index: number, position: Position) {
  return replaceClip(cut, index, { [cut.vertical ? "portrait" : "wide"]: position });
}
