import assert from "node:assert/strict";
import test from "node:test";
import { constrain, duration, initialCut, moveTitle, shotAt, shots, stamp } from "../src/lib/live/model.ts";

test("opening a sample edit applies only the requested effects to a fresh cut", () => {
  const cut = initialCut(new URLSearchParams("vertical&short&other"));
  assert.equal(cut.vertical, true);
  assert.equal(cut.short, true);
  assert.equal(cut.mono, false);
  assert.equal(initialCut(new URLSearchParams("mono")).mono, true);

  cut.titles[0] = "My film";
  const original = initialCut();
  assert.equal(original.vertical || original.short || original.mono, false);
  assert.deepEqual(original.titles, ["Beyond", "Crossing", "Escape", "Beyond"]);
});

test("the playhead changes shots on the first frame of each cut and stays on the last shot at the end", () => {
  assert.equal(duration, 20);
  assert.equal(shotAt(-1), 0);
  assert.equal(shotAt(0), 0);
  for (const [index, file] of ["sun", "peak", "drive", "orbit"].entries()) {
    const start = index * 5;
    assert.equal(shots[shotAt(start)].file, file);
    assert.equal(shots[shotAt(start + 5 - 1 / 24)].file, file);
  }
  assert.equal(shotAt(duration), 3);
  assert.equal(shotAt(duration + 1), 3);
  assert.equal(stamp(119 / 24), "00:04:23");
  assert.equal(stamp(5), "00:05:00");
  assert.equal(stamp(duration), "00:20:00");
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
  assert.deepEqual(first.wide[1], { x: .4, y: .3 });
  assert.deepEqual(second.wide[1], { x: .6, y: .7 });
  assert.deepEqual(second.portrait, original.portrait);
  assert.deepEqual(vertical.wide, original.wide.with(1, { x: .6, y: .7 }));
  assert.deepEqual(vertical.portrait, original.portrait.with(1, { x: .5, y: .2 }));
  assert.deepEqual(vertical.titles, original.titles);
});
