import assert from "node:assert/strict";
import test from "node:test";
import {
  constrain, duration, fps, initialCut, makeClip, moveTitle, reorder, replaceClip, sequence, shotAt, shots, split, stamp,
} from "../src/lib/live/model.ts";

test("opening a sample edit applies only the requested effects to a fresh cut", () => {
  const cut = initialCut(new URLSearchParams("vertical&short&other"));
  assert.equal(cut.vertical, true);
  assert.equal(cut.short, true);
  assert.equal(cut.mono, false);
  assert.equal(initialCut(new URLSearchParams("mono")).mono, true);

  cut.clips[0].title = "My film";
  const original = initialCut();
  assert.equal(original.vertical || original.short || original.mono, false);
  assert.deepEqual(original.clips.map(c => c.title), ["Beyond", "Crossing", "Escape", "Beyond"]);
  assert.equal(original.showTitles, true);
});

test("the playhead changes shots on the first frame of each cut and stays on the last shot at the end", () => {
  const clips = sequence(initialCut());
  const end = duration(clips);
  const fileAt = time => shots[clips[shotAt(clips, time)].media].file;
  assert.equal(end, 20);
  assert.equal(shotAt(clips, -1), 0);
  assert.equal(shotAt(clips, 0), 0);
  for (const [index, file] of ["sun", "peak", "drive", "orbit"].entries()) {
    const start = index * 5;
    assert.equal(fileAt(start), file);
    assert.equal(fileAt(start + 5 - 1 / fps), file);
  }
  assert.equal(shotAt(clips, end), 3);
  assert.equal(shotAt(clips, end + 1), 3);
  assert.equal(stamp(119 / 24), "00:04:23");
  assert.equal(stamp(5), "00:05:00");
  assert.equal(stamp(end), "00:20:00");
  assert.equal(stamp(60 + 1 / fps), "01:00:01");
});

test("title bounds keep both edges visible and center a wide title after reframing", () => {
  assert.deepEqual(constrain({ x: -1, y: 0 }, .43), { x: .25, y: .12 });
  assert.deepEqual(constrain({ x: 2, y: 1 }, .43), { x: .75, y: .88 });
  assert.deepEqual(constrain({ x: .3, y: .6 }, .43), { x: .3, y: .6 });
  assert.deepEqual(constrain({ x: .3, y: .6 }, .98), { x: .5, y: .6 });
});

test("repeated title moves preserve undo snapshots and each shot's placement in both formats", () => {
  const original = initialCut();
  const first = moveTitle(original, 1, { x: .4, y: .3 });
  const second = moveTitle(first, 1, { x: .6, y: .7 });
  const vertical = moveTitle({ ...second, vertical: true }, 1, { x: .5, y: .2 });

  assert.deepEqual(original, initialCut());
  assert.deepEqual(first.clips[1].wide, { x: .4, y: .3 });
  assert.deepEqual(second.clips[1].portrait, original.clips[1].portrait);
  assert.deepEqual(vertical.clips, original.clips.with(1, {
    ...original.clips[1], wide: { x: .6, y: .7 }, portrait: { x: .5, y: .2 },
  }));
});

test("reordering carries the whole clip and leaves invalid or redundant moves untouched", () => {
  const cut = replaceClip(initialCut(), 3, { start: 1, length: 3, title: "Orbit", style: "label" });
  const moved = reorder(cut, 3, 0);
  assert.deepEqual(moved.clips.map(c => c.media), [3, 0, 1, 2]);
  assert.deepEqual(moved.clips[0], cut.clips[3]);
  assert.equal(shotAt(moved.clips, 3), 1);
  assert.equal(duration(moved.clips), 18);
  assert.deepEqual(reorder(moved, 0, 3), cut);
  assert.deepEqual(cut.clips.map(c => c.media), [0, 1, 2, 3]);
  for (const [from, to] of [[0, 0], [-1, 2], [0, 4], [4, 0], [2, -1]]) {
    assert.equal(reorder(cut, from, to), cut);
  }
});

test("the ten-second cut trims proportionately and keeps each in-point and the original sequence", () => {
  const clips = [makeClip(0, 4), { ...makeClip(1, 4), start: 1 }, makeClip(4, 12)];
  const cut = { ...initialCut(), short: true, clips };
  const short = sequence(cut);
  assert.deepEqual(short.map(c => [c.media, c.start, c.length]), [[0, 0, 2], [1, 1, 2], [4, 0, 6]]);
  assert.equal(duration(short), 10);
  assert.equal(duration(sequence(cut, true)), 20);
  assert.deepEqual(sequence({ ...cut, short: false }), clips);
  for (const length of [8, 10]) {
    assert.equal(duration(sequence({ ...cut, clips: [makeClip(0, length)] })), length);
  }
});

test("splitting twice keeps source offsets and lets each piece have its own title and placements", () => {
  const original = reorder(initialCut(), 3, 1);
  const first = split(original, 6.01);
  assert.ok(first);
  const second = split(first, 8);
  assert.ok(second);
  assert.deepEqual(second.clips.slice(1, 4).map(c => [c.media, c.start, c.length]), [
    [3, 0, 1], [3, 1, 2], [3, 3, 2],
  ]);
  assert.equal(duration(second.clips), 20);
  assert.equal(shotAt(second.clips, 8), 3);
  const named = replaceClip(second, 2, { title: "Moonrise" });
  const wide = moveTitle(named, 2, { x: .4, y: .3 });
  const both = moveTitle({ ...wide, vertical: true }, 2, { x: .5, y: .2 });
  assert.deepEqual(both.clips, second.clips.with(2, {
    ...second.clips[2], title: "Moonrise", wide: { x: .4, y: .3 }, portrait: { x: .5, y: .2 },
  }));
  assert.equal(second.clips[2].title, "Beyond");
  assert.equal(first.clips[2].length, 4);
  assert.equal(original.clips[1].length, 5);
});

test("splitting a shortened edit keeps its ten seconds and allows one frame on either side", () => {
  const cut = initialCut(new URLSearchParams("short"));
  assert.equal(split({ ...cut, clips: [] }, 0), null);
  for (const time of [-1, 0, .01, 2.5, 5, 7.5, 10, 11]) assert.equal(split(cut, time), null);
  for (const time of [1 / fps, 2.5 - 1 / fps]) {
    const result = split(cut, time);
    assert.ok(result, `Expected a split at ${time}s`);
    assert.equal(result.short, false);
    assert.equal(duration(sequence(result)), 10);
    assert.equal(result.clips[0].length, time);
    assert.equal(result.clips[1].start, time);
    assert.equal(result.clips[1].length + time, 2.5);
  }
  assert.equal(duration(cut.clips), 20);
});
