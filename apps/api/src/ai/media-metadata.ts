import { createHash } from "node:crypto";
import { crc32, inflateSync } from "node:zlib";
import { AI_IMAGE_BYTES, AI_VIDEO_BYTES } from "@app-hub/contracts";
import { decode } from "jpeg-js";
import type { MediaMetadata } from "../db/schema/media.ts";

export class InvalidMedia extends Error {
  constructor() {
    super("Tệp hỏng, quá giới hạn hoặc chưa hỗ trợ định dạng này");
  }
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new InvalidMedia();
}

export function byteLimit(mime: string): number {
  if (mime === "video/mp4") return AI_VIDEO_BYTES;
  if (mime === "audio/wav") return 16 * 1024 * 1024;
  if (mime === "image/jpeg" || mime === "image/png") return AI_IMAGE_BYTES;
  throw new InvalidMedia();
}

const ascii = (data: Uint8Array, start: number, size = 4) => String.fromCharCode(...data.subarray(start, start + size));
const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function imageSize(width: number, height: number) {
  check(width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 4_194_304);
  return { width, height, durationMs: null, hasAudio: false };
}

// PNG tĩnh 8 bit, không xen kẽ. Kiểm cả CRC và dung lượng sau giải nén.
function png(bytes: Uint8Array) {
  const data = view(bytes);
  check(data.getUint32(0) === 0x89504e47 && data.getUint32(4) === 0x0d0a1a0a);
  const dimensions = imageSize(data.getUint32(16), data.getUint32(20));
  const channels = [1, 0, 3, 1, 2, 0, 4][data.getUint8(25)];
  check(channels && data.getUint8(24) === 8 && data.getUint32(25) % 0x1000000 === 0);
  const parts = [];
  for (let start = 8, i = 0; start < bytes.length && i < 2048; i++) {
    const end = start + 8 + data.getUint32(start);
    const tag = ascii(bytes, start + 4);
    check(end + 4 <= bytes.length && crc32(bytes.subarray(start + 4, end)) === data.getUint32(end));
    check(i === 0 ? tag === "IHDR" && end === 29 : tag !== "IHDR" && tag !== "acTL");
    if (tag === "IDAT") parts.push(bytes.subarray(start + 8, end));
    if (tag === "IEND") {
      check(end + 4 === bytes.length && end === start + 8 && parts.length);
      const stride = dimensions.width * channels + 1;
      const size = dimensions.height * stride;
      const scanlines = inflateSync(Buffer.concat(parts), { maxOutputLength: size });
      check(scanlines.length === size);
      for (let offset = 0; offset < size; offset += stride) check(scanlines[offset]! <= 4);
      return { ...dimensions, codec: "png" as const };
    }
    start = end + 4;
  }
  throw new InvalidMedia();
}

function jpeg(bytes: Uint8Array) {
  check(bytes[0] === 255 && bytes[1] === 216 && bytes.at(-2) === 255 && bytes.at(-1) === 217);
  const { width, height } = decode(bytes, {
    useTArray: true,
    tolerantDecoding: false,
    maxResolutionInMP: 4.2,
    maxMemoryUsageInMB: 48,
  });
  return { ...imageSize(width, height), codec: "jpeg" as const };
}

/** Đọc một ảnh còn trong bộ nhớ. Tệp của người dùng luôn đi qua `inspectObject`. */
export const inspectImage = (bytes: Uint8Array) => (bytes[0] === 0x89 ? png(bytes) : jpeg(bytes));

function wav(bytes: Uint8Array) {
  const data = view(bytes);
  check(ascii(bytes, 0) === "RIFF" && ascii(bytes, 8) === "WAVE" && data.getUint32(4, true) === bytes.length - 8);
  let rate = 0;
  let frameSize = 0;
  for (let pos = 12, i = 0; pos < bytes.length && i < 32; i++) {
    const tag = ascii(bytes, pos);
    const size = data.getUint32(pos + 4, true);
    if (tag === "fmt ") {
      check(!rate && size >= 16 && data.getUint16(pos + 8, true) === 1 && data.getUint16(pos + 22, true) === 16);
      rate = data.getUint32(pos + 12, true);
      frameSize = data.getUint16(pos + 10, true) * 2;
      check(rate >= 8000 && rate <= 96000 && (frameSize === 2 || frameSize === 4));
      check(data.getUint32(pos + 16, true) === frameSize * rate && data.getUint16(pos + 20, true) === frameSize);
    }
    if (tag === "data") {
      check(rate > 0 && size > 0 && size % frameSize === 0 && pos + 8 + size === bytes.length);
      const durationMs = Math.ceil((size * 1000) / (frameSize * rate));
      check(durationMs <= 600_000);
      return { width: 0, height: 0, hasAudio: true, durationMs, codec: "pcm" as const };
    }
    pos += 8 + size + (size % 2);
  }
  throw new InvalidMedia();
}

// Chỉ nhận MP4 không phân mảnh, một mdat, bảng mẫu 32 bit và moov tối đa 1 MiB.
// Đọc bảng mẫu theo khoảng. Không gom nội dung video trong bộ nhớ Worker.
function children(data: Uint8Array, type: string) {
  const matches = [];
  for (let pos = 0, i = 0; pos < data.length; i++) {
    const size = view(data).getUint32(pos);
    check(i < 256 && size >= 8 && pos + size <= data.length);
    if (ascii(data, pos + 4) === type) matches.push(data.subarray(pos + 8, pos + size));
    pos += size;
  }
  return matches;
}

function child(data: Uint8Array, type: string) {
  const matches = children(data, type);
  check(matches.length === 1);
  return matches[0]!;
}

function duration(header: Uint8Array) {
  check(header[0] === 0);
  const scale = view(header).getUint32(12);
  const ticks = view(header).getUint32(16);
  check(scale > 0 && ticks > 0);
  return { ms: Math.round((ticks * 1000) / scale), ticks, scale };
}

function verifySamples(table: Uint8Array, ticks: number, start: number, end: number) {
  const times = view(child(table, "stts"));
  const sizes = view(child(table, "stsz"));
  const chunks = view(child(table, "stco"));
  const mapping = view(child(table, "stsc"));
  const count = sizes.getUint32(8);
  check(count > 0 && count <= 20_000);
  let total = 0;
  let samples = 0;
  for (let i = 0; i < times.getUint32(4); i++) {
    const n = times.getUint32(8 + i * 8);
    const delta = times.getUint32(12 + i * 8);
    check(n && delta && n <= count);
    samples += n;
    total += n * delta;
  }
  check(samples === count && total === ticks && mapping.getUint32(8) === 1);
  let sample = 0;
  let group = 0;
  let last = start;
  for (let i = 1; i <= chunks.getUint32(4); i++) {
    let offset = chunks.getUint32(4 + 4 * i);
    if (group + 1 < mapping.getUint32(4) && i === mapping.getUint32(20 + group * 12)) group++;
    const n = mapping.getUint32(12 + group * 12);
    check(offset >= last && n && sample + n <= count && mapping.getUint32(16 + group * 12) === 1);
    for (let k = 0; k < n; k++, sample++) {
      const size = sizes.getUint32(4) || sizes.getUint32(12 + sample * 4);
      check(size && offset + size <= end);
      offset += size;
    }
    last = offset;
  }
  check(sample === count && group + 1 === mapping.getUint32(4));
  return { offset: chunks.getUint32(8), length: sizes.getUint32(4) || sizes.getUint32(12) };
}

type RangeReader = (offset: number, length: number) => Promise<Uint8Array>;

// Yêu cầu cấu hình AVC có SPS và khung đầu giải mã độc lập. Không chỉ
// dựa vào nhãn avc1, vì mdat rỗng hoặc giả vẫn có thể có bảng mẫu hợp lệ.
async function verifyFirstFrame(range: RangeReader, first: { offset: number; length: number }, config: Uint8Array) {
  check((config[4]! & 3) === 3 && (config[5]! & 31) > 0 && (config[8]! & 31) === 7);
  const bytes = await range(first.offset, Math.min(first.length, 65_536));
  for (let pos = 0; pos + 5 <= bytes.length;) {
    const length = view(bytes).getUint32(pos);
    const type = bytes[pos + 4]!;
    check(length > 0 && pos + 4 + length <= first.length && (type & 128) === 0);
    if ((type & 31) === 5) return;
    pos += length + 4;
  }
  throw new InvalidMedia();
}

async function mp4(size: number, range: RangeReader, maxMs: number) {
  let movie: Uint8Array | undefined;
  let start = 0;
  let end = 0;
  for (let pos = 0, i = 0; pos < size; i++) {
    check(i < 16 && pos + 8 <= size);
    const header = await range(pos, 8);
    const length = view(header).getUint32(0);
    const type = ascii(header, 4);
    check(length >= 8 && pos + length <= size && (pos > 0 || type === "ftyp"));
    if (type === "ftyp") {
      check(pos === 0 && length >= 16);
      const brand = ascii(await range(8, 4), 0);
      check(["isom", "iso2", "mp41", "mp42", "avc1", "M4V "].includes(brand));
    } else if (type === "moov") {
      check(!movie && length <= 1024 * 1024);
      movie = await range(pos + 8, length - 8);
    } else if (type === "mdat") {
      check(!start && length > 8);
      start = pos + 8;
      end = pos + length;
    } else {
      check(["free", "skip", "wide"].includes(type));
    }
    pos += length;
  }
  check(movie && start && !children(movie, "mvex").length);
  const durationMs = duration(child(movie, "mvhd")).ms;
  check(durationMs > 0 && durationMs <= maxMs);
  let width = 0;
  let height = 0;
  let hasAudio = false;
  const tracks = children(movie, "trak");
  check(tracks.length <= 2);
  for (const track of tracks) {
    const media = child(track, "mdia");
    const { ms, ticks, scale } = duration(child(media, "mdhd"));
    const type = ascii(child(media, "hdlr"), 8);
    // AAC có thể có một khung đệm ở mỗi đầu, mỗi khung 1024 mẫu.
    const padding = type === "soun" && scale >= 8000 ? Math.ceil(2048_000 / scale) : 1;
    check(ms > 0 && Math.abs(ms - durationMs) <= padding);
    const table = child(child(media, "minf"), "stbl");
    const first = verifySamples(table, ticks, start, end);
    const desc = child(table, "stsd");
    check(view(desc).getUint32(4) === 1);
    if (type === "vide") {
      const avc = child(desc.subarray(8), "avc1");
      const config = child(avc.subarray(78), "avcC");
      check(!width && config[0] === 1 && config.length >= 12);
      await verifyFirstFrame(range, first, config);
      width = view(avc).getUint16(24);
      height = view(avc).getUint16(26);
      check(width && height && width <= 4096 && height <= 4096 && width * height <= 8_847_360);
      const tkhd = view(child(track, "tkhd"));
      check(tkhd.getUint8(0) === 0 && tkhd.getUint32(40) === 65536 && tkhd.getUint32(56) === 65536);
      check(tkhd.getUint32(76) === width * 65536 && tkhd.getUint32(80) === height * 65536);
    } else {
      check(!hasAudio && type === "soun");
      const audio = child(desc.subarray(8), "mp4a");
      const esds = child(audio.subarray(28), "esds");
      const decoder = esds.indexOf(4, 5);
      let p = decoder + 1;
      while (esds[p]! >= 128 && p < decoder + 5) p++;
      check(decoder >= 5 && p < decoder + 5 && esds[p + 1] === 0x40);
      hasAudio = true;
    }
  }
  check(width);
  return { codec: "h264" as const, width, height, hasAudio, durationMs };
}

export async function inspectObject(bucket: R2Bucket, key: string, mime: string, maxMs = 60_000) {
  const object = await bucket.get(key);
  if (!object) throw new Error("Chưa đọc được tệp");
  if (object.size < 1 || object.size > byteLimit(mime)) {
    await object.body.cancel();
    throw new InvalidMedia();
  }
  const hash = createHash("sha256");
  const video = mime === "video/mp4";
  const bytes = video ? new Uint8Array() : new Uint8Array(object.size);
  let offset = 0;
  for await (const chunk of object.body) {
    if (!video) bytes.set(chunk, offset);
    hash.update(chunk);
    offset += chunk.length;
  }
  check(offset === object.size);
  const range: RangeReader = async (offset, length) => {
    const part = await bucket.get(key, { range: { offset, length } });
    if (!part || part.etag !== object.etag) throw new Error("Tệp đã thay đổi trong lúc kiểm tra");
    return new Uint8Array(await part.arrayBuffer());
  };
  try {
    const info = video
      ? await mp4(object.size, range, maxMs)
      : mime === "image/jpeg"
        ? jpeg(bytes)
        : mime === "image/png"
          ? png(bytes)
          : wav(bytes);
    const metadata: MediaMetadata = { ...info, sha256: hash.digest("hex") };
    return { metadata, sizeBytes: offset };
  } catch (error) {
    if (video && !(error instanceof RangeError)) throw error;
    throw new InvalidMedia();
  }
}
