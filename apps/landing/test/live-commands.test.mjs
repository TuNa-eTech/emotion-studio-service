import assert from "node:assert/strict";
import test from "node:test";
import { en, vi } from "../src/lib/live/copy.ts";
import { parseEdit } from "../src/lib/live/commands.ts";

const short = { type: "short", enabled: true };
const vertical = { type: "vertical", enabled: true };
const mono = { type: "mono", enabled: true };
const first = { type: "first", shot: 3 };

test("a combined prompt orders source clips before applying the requested title", () => {
  const trailer = [first, short, vertical];
  assert.deepEqual(parseEdit("Dựng trailer dọc 10 giây, mở đầu bằng phi hành gia"), trailer);
  assert.deepEqual(parseEdit("Make a 10s vertical trailer. Open with the astronaut."), trailer);
  assert.deepEqual(parseEdit("Make a 10-second vertical trailer called Orbit. Start with the astronaut."), [
    ...trailer, { type: "title", text: "Orbit" },
  ]);
  assert.deepEqual(parseEdit("Dung trailer doc 10 giay ten “Quỹ Đạo”, bat dau bang phi hanh gia."), [
    ...trailer, { type: "title", text: "Quỹ Đạo" },
  ]);
});

test("quoted title text keeps its case and punctuation and never becomes a command", () => {
  const name = text => [{ type: "title", text }];
  assert.deepEqual(parseEdit('Change the title to "Undo, Black and White".'), name("Undo, Black and White"));
  assert.deepEqual(parseEdit("Đổi tiêu đề thành ‘Ánh sáng!’"), name("Ánh sáng!"));
  assert.deepEqual(parseEdit("Đặt tên cho phim là Giấc Mơ"), name("Giấc Mơ"));
  assert.deepEqual(parseEdit("Đổi tiêu đề 'Beyond' thành 'Đường về'"), name("Đường về"));
  assert.deepEqual(parseEdit("Đổi dòng chữ thành Chạm sao"), name("Chạm sao"));
  assert.deepEqual(parseEdit("Make a trailer called Beyond from these four clips."), name("Beyond"));
  assert.deepEqual(parseEdit("Đổi tiêu đề thành Mưa và chuyển sang đen trắng"), [mono, ...name("Mưa")]);
});

test("ordering addresses both ends independently using subjects or clip numbers", () => {
  assert.deepEqual(parseEdit("Đưa cảnh ô tô lên đầu"), [{ type: "first", shot: 2 }]);
  assert.deepEqual(parseEdit("Start with the car"), [{ type: "first", shot: 2 }]);
  assert.deepEqual(parseEdit("Put the boat first and end with the sunset"), [
    { type: "first", shot: 1 }, { type: "last", shot: 0 },
  ]);
  assert.deepEqual(parseEdit("Đưa cảnh 4 lên đầu rồi cho cảnh 1 xuống cuối"), [first, { type: "last", shot: 0 }]);
});

test("moving titles supports an annotation or a location, without confusing them", () => {
  for (const request of ["Move the title here", "Dời tiêu đề đến đây", "Đặt chữ ở điểm đã đánh dấu"]) {
    assert.deepEqual(parseEdit(request), [{ type: "place" }]);
  }
  assert.deepEqual(parseEdit("Đưa tiêu đề xuống góc dưới bên trái"), [{ type: "move", x: .28, y: .8 }]);
  assert.deepEqual(parseEdit("Move the text to the top right"), [{ type: "move", x: .72, y: .2 }]);
  assert.deepEqual(parseEdit("Căn chữ ở giữa"), [{ type: "move", x: .5, y: .5 }]);
  assert.deepEqual(parseEdit("Ẩn tất cả tiêu đề"), [{ type: "hideTitles" }]);
  assert.deepEqual(parseEdit("Show the titles"), [{ type: "showTitles" }]);
});

test("edits can be combined and reversed in either language", () => {
  assert.deepEqual(parseEdit("Rút còn 10 giây"), [short]);
  assert.deepEqual(parseEdit("Make a ten-second trailer called Orbit"), [short, { type: "title", text: "Orbit" }]);
  assert.deepEqual(parseEdit("Reframe for Shorts"), [vertical]);
  assert.deepEqual(parseEdit("Crop to 9:16 and make it black and white"), [vertical, mono]);
  const revert = [short, vertical, mono].map(({ type }) => ({ type, enabled: false }));
  assert.deepEqual(parseEdit("Restore the 20s cut, go back to widescreen and bring back the color"), revert);
  assert.deepEqual(parseEdit("Trở về 20 giây, 16:9, khôi phục màu"), revert);
  assert.deepEqual(parseEdit("Hoàn tác"), [{ type: "undo" }]);
  assert.deepEqual(parseEdit("Redo"), [{ type: "redo" }]);
  assert.deepEqual(parseEdit("Làm lại từ đầu"), [{ type: "reset" }]);
});

test("unknown requests, unsupported durations and quoted non-titles do not edit anything", () => {
  for (const text of ["", "Thêm nhạc", "Thêm nhạc ‘Nắng’", "Không chuyển sang khung dọc", "Edit shot 2", "Cut to 15 seconds", "Shorten to 15 seconds", "Shorten to 15s", 'Play "Orbit"', "Don't make it vertical", "Turn the text red"]) {
    assert.deepEqual(parseEdit(text), [], text);
  }
});

test("speed commands are not mistaken for trims and conflicting edits are declined", () => {
  for (const text of [
    "2x", "Tăng tốc độ x2", "Make it faster", "Double the speed", "slower", "Tốc độ gốc",
    "Cắt còn 10 giây và 20 giây", "Make it both horizontal and vertical", "Đưa chữ sang trái và phải",
    "Start with the car and end with the car", "Hide titles and move the title here",
  ]) assert.deepEqual(parseEdit(text), [], text);
  assert.deepEqual(parseEdit("Trở lại bản hai mươi giây"), [{ type: "short", enabled: false }]);
});

test("every bilingual chat suggestion has a supported edit", () => {
  for (const copy of [en, vi]) {
    assert.deepEqual(parseEdit(copy.start), [first, short, vertical]);
    assert.deepEqual(parseEdit(copy.mark), [{ type: "place" }]);
    assert.deepEqual(parseEdit(copy.short), [short]);
    assert.deepEqual(parseEdit(copy.fullCut), [{ type: "short", enabled: false }]);
    assert.deepEqual(parseEdit(copy.vertical), [vertical]);
    assert.deepEqual(parseEdit(copy.wide), [{ type: "vertical", enabled: false }]);
    assert.deepEqual(parseEdit(copy.mono), [mono]);
    assert.deepEqual(parseEdit(copy.color), [{ type: "mono", enabled: false }]);
    assert.deepEqual(parseEdit(copy.hideTitles), [{ type: "hideTitles" }]);
    assert.deepEqual(parseEdit(copy.showTitles), [{ type: "showTitles" }]);
  }
  assert.deepEqual(parseEdit("Đổi tiêu đề thành “Bình minh” và đưa chữ xuống dưới"), [
    { type: "title", text: "Bình minh" }, { type: "move", x: .5, y: .8 },
  ]);
  assert.deepEqual(parseEdit("Change the title to “Dawn” and move the text to the bottom"), [
    { type: "title", text: "Dawn" }, { type: "move", x: .5, y: .8 },
  ]);
});
