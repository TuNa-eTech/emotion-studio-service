export type Command =
  | { type: "title"; text: string }
  | { type: "move"; x: number; y: number }
  | { type: "vertical" | "short" | "mono"; enabled: boolean }
  | { type: "undo" | "redo" | "reset" | "place" | "hideTitles" | "showTitles" }
  | { type: "first" | "last"; shot: number };

function fold(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

const names = [
  /\b(?:called|named|(?:re)?name (?:it|this|the film|the trailer)(?: to)?|title (?:it|this))\b/,
  /\b(?:change|set|rename|replace) (?:the |this )?(?:title|text) (?:to|with)\b/,
  /\b(?:doi|sua|thay) (?:tieu de|(?:dong )?chu) (?:thanh|sang|la)\b/,
  /\bten\b(?![- ]sec)(?: (?:cho )?(?:phim|trailer|video|clip))?(?: la| thanh)?/,
  /\b(?:title:|tieu de:|tieu de la\b)/,
];

// Tách tên trước khi đọc lệnh để những tên như “Black and White” không bật hiệu ứng.
function extractTitle(text: string) {
  const folded = fold(text);
  const name = names.map(re => re.exec(folded)).find(Boolean);
  const quotes = /"([^"]+)"|“([^”]+)”|‘([^’]+)’|(?:^|\s)'([^']+)'/g;
  const quote = Array.from(text.matchAll(quotes)).at(-1);
  if (quote) {
    const title = quote.slice(1).find(Boolean)?.trim();
    const words = fold(text.replace(quotes, " text ")).replace(/ +/g, " ");
    const prefix = folded.slice(0, quote.index);
    const named = name || /\b(?:write|title|text|viet|tieu de|chu)\b|\b(?:put|add|dat|them)\s*$/.test(prefix);
    return { words, title: named ? title : undefined };
  }
  if (!name) return { words: folded };
  const start = name.index + name[0].length;
  const rest = folded.slice(start);
  const end = rest.search(/[,.!?;\n]|\s+(?:and|then|va|roi|from|tu bon canh|nhe|please)\b/);
  const stop = end === -1 ? text.length : start + end;
  return { words: folded.slice(0, name.index) + " " + folded.slice(stop), title: text.slice(start, stop).trim() };
}

// Mỗi tên chỉ về một cảnh nguồn, kể cả sau khi các cảnh đã đổi vị trí.
const subjects = [
  /\b(?:sun|sunset|sunrise|explorer|mat troi|hoang hon|binh minh|co gai)\b/,
  /\b(?:boat|fjord|peak|mountains?|ocean|sea|thuyen|tau|bien|nui)\b/,
  /\b(?:car|drive|night|road|xe|o to|duong dem)\b/,
  /\b(?:astronaut|orbit|space|phi hanh gia|vu tru|quy dao|khong gian)\b/,
];

function order(words: string): Command[] | null {
  const edits: Command[] = [];
  for (const clause of words.split(/[,;.!?\n]|\b(?:and|then|roi|va)\b/)) {
    const first = /\b(?:first|(?:start|begin|open|lead) (?:with|on|in)|mo dau|bat dau|len dau|dau tien)\b/.test(clause);
    const last = /\b(?:last|(?:end|finish|close) (?:with|on|in)|ket thuc|ket phim|cuoi(?: cung)?)\b/.test(clause);
    if (first && last) return null;
    if (!first && !last) continue;
    const number = /\b(?:shot|clip|scene|canh) (?:so )?#?([1-4])\b/.exec(clause);
    const shot = number ? Number(number[1]) - 1 : subjects.findIndex(re => re.test(clause));
    if (shot === -1) continue;
    const type = first ? "first" : "last";
    if (edits.some(edit => edit.type === type || ("shot" in edit && edit.shot === shot))) return null;
    edits.push({ type, shot });
  }
  return edits;
}

function placement(words: string): Command | null | undefined {
  if (!/\b(?:titles?|text|heading|chu|tieu de|move it|put it|place it)\b/.test(words)) return;
  if (/\b(?:here|mark(?:ed)?|point|pin|day|danh dau|diem nay|vi tri nay)\b/.test(words)) return { type: "place" };
  const left = /\b(?:left|trai)\b/.test(words);
  const right = /\b(?:right|phai)\b/.test(words);
  const top = /\b(?:top|upper|up|tren)\b/.test(words);
  const bottom = /\b(?:bottom|lower|down|duoi)\b/.test(words);
  if ((left && right) || (top && bottom)) return null;
  if (left || right || top || bottom || /\b(?:center|centre|middle|giua)\b/.test(words)) {
    return { type: "move", x: left ? .28 : right ? .72 : .5, y: top ? .2 : bottom ? .8 : .5 };
  }
  return undefined;
}

// Chỉ áp dụng các thao tác mà trình dựng mẫu thực hiện được. Không đoán khi thiếu lệnh.
export function parseEdit(text: string): Command[] {
  const { words: request, title } = extractTitle(text.normalize("NFC").trim().replace(/[ \t]+/g, " "));
  const words = request.replace(/\bhai muoi\b/g, "20");
  if (/\b(?:soundtrack|music|audio|nhac|am thanh)\b/.test(words)) return [];
  if (/\b(?:do not|don['’]t|dung co|khong (?:can|muon|doi|chuyen|dung|cat|lam|them))\b/.test(words)) return [];
  if (/\b(?:reset|start over|ve ban dau|lam lai tu dau|bat dau lai|dat lai)\b/.test(words)) return [{ type: "reset" }];
  if (/\b(?:undo|hoan tac)\b/.test(words)) return [{ type: "undo" }];
  if (/\b(?:redo|lam lai)\b/.test(words)) return [{ type: "redo" }];

  const edits = order(words);
  if (!edits) return [];
  let ambiguous = false;
  const effect = (type: "short" | "vertical" | "mono", on: RegExp, off: RegExp) => {
    const enabled = on.test(words);
    const disabled = off.test(words);
    if (enabled && disabled) ambiguous = true;
    else if (enabled || disabled) edits.push({ type, enabled });
  };
  // Cắt bớt thời lượng từng cảnh không thay đổi tốc độ phát.
  if (/\b(?!(?:10|20)(?!\d))\d+[- ]?(?:s|secs?|seconds?|giay)\b/.test(words)) return [];
  effect("short",
    /\b(?:(?:10|ten|muoi)[ -]?(?:s|secs?|seconds?|giay)|shorten|rut gon|ngan hon)\b/,
    /\b(?:(?:20|twenty)[ -]?(?:s|secs?|seconds?|giay)|restore (?:the )?full clips|khoi phuc do dai)\b/);
  effect("vertical",
    /\b(?:vertical|portrait|shorts|reels|tiktok|9\s*[:/]\s*16|doc)\b/,
    /\b(?:widescreen|horizontal|landscape|16\s*[:/]\s*9|ngang)\b/);
  effect("mono",
    /\b(?:black[ -](?:and[ -])?white|black & white|b&w|gr[ae]yscale|monochrome|noir|den trang|trang den)\b/,
    /\b(?:(?:restore|bring back|back to) (?:the |original )*colou?rs?|in colou?r|khoi phuc mau|mau goc|co mau|tra lai mau)\b/);

  const hide = /\b(?:hide|remove|delete|an|tat|xoa|bo) (?:all |the |tat ca |toan bo )*(?:titles?|text|tieu de|chu)\b/.test(words);
  const show = /\b(?:show|restore|hien|bat) (?:all |the |lai |tat ca )*(?:titles?|text|tieu de|chu)\b/.test(words);
  const move = placement(words);
  if (ambiguous || move === null || (hide && (show || move || title))) return [];
  if (title && title.length <= 24) edits.push({ type: "title", text: title });
  if (hide || show) edits.push({ type: hide ? "hideTitles" : "showTitles" });
  if (move) edits.push(move);
  return edits;
}
