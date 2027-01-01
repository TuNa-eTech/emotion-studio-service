export const shots = [
  { file: "sun", title: "Beyond", focus: .79 },
  { file: "peak", title: "Crossing", focus: .91 },
  { file: "drive", title: "Escape", focus: .78 },
  { file: "orbit", title: "Beyond", focus: .78 },
];

export const shotLength = 5;
export const duration = shots.length * shotLength;
export const fps = 24;
export const effects = ["short", "vertical", "mono"] as const;
export type Effect = typeof effects[number];
export type Position = { x: number; y: number };
export type Cut = Record<Effect, boolean> & {
  titles: string[];
  wide: Position[];
  portrait: Position[];
};

export function initialCut(params = new URLSearchParams()): Cut {
  return {
    short: params.has("short"),
    vertical: params.has("vertical"),
    mono: params.has("mono"),
    titles: shots.map(s => s.title),
    wide: shots.map(() => ({ x: .285, y: .48 })),
    portrait: shots.map(() => ({ x: .5, y: .74 })),
  };
}

export function shotAt(time: number) {
  return Math.max(0, Math.min(shots.length - 1, Math.floor(time / shotLength)));
}

export function stamp(time: number) {
  const frames = Math.floor(time * fps);
  const two = (n: number) => String(n).padStart(2, "0");
  return `00:${two(Math.floor(frames / fps))}:${two(frames % fps)}`;
}

// Kiểm tra cả chiều rộng thực của tên phim, kể cả sau khi đổi khung hay đổi phông.
export function constrain(position: Position, width: number): Position {
  const edge = Math.min(.5, width / 2 + .035);
  return {
    x: Math.min(1 - edge, Math.max(edge, position.x)),
    y: Math.min(.88, Math.max(.12, position.y)),
  };
}

export function moveTitle(cut: Cut, index: number, position: Position) {
  const key = cut.vertical ? "portrait" : "wide";
  return { ...cut, [key]: cut[key].with(index, position) };
}
