// Task 10 (audit §04: "снимать EXIF"): what kind of image a file really is, and the same image without the data a
// camera hides in it (GPS position, time, device, owner, thumbnails). The browser already re-encodes every photo
// on a canvas, which drops all of it; this is the server's own guarantee for any file that reaches it.

export type ImageKind = "jpeg" | "png" | "webp";

/** The image kind by the file's first bytes, whatever it is called or claims to be. */
export function sniffImage(b: Uint8Array): ImageKind | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return "png";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  return null;
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u32be = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const u32le = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

class Malformed extends Error {}

// JPEG: keep JFIF (APP0), the colour profile (APP2 ICC) and Adobe's colour flag (APP14); drop every other APPn
// (APP1 = EXIF and XMP, APP13 = IPTC, …) and comments. Everything from the scan on is copied as it is.
const KEEP_APP = new Set([0xe0, 0xe2, 0xee]);

function stripJpeg(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let at = 2;
  while (at < b.length) {
    if (b[at] !== 0xff) throw new Malformed("jpeg: marker expected");
    let m = at + 1;
    while (m < b.length && b[m] === 0xff) m++; // fill bytes
    const marker = b[m];
    if (marker === undefined) throw new Malformed("jpeg: truncated");
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      parts.push(b.subarray(at, m + 1)); // markers without a length
      at = m + 1;
      if (marker === 0xd9) break;
      continue;
    }
    if (m + 2 >= b.length) throw new Malformed("jpeg: truncated");
    const len = (b[m + 1] << 8) | b[m + 2];
    const end = m + 1 + len;
    if (len < 2 || end > b.length) throw new Malformed("jpeg: bad segment length");
    if (marker === 0xda) {
      parts.push(b.subarray(at)); // start of scan: the image data and everything after it
      return join(parts);
    }
    const drop = marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !KEEP_APP.has(marker));
    if (!drop) parts.push(b.subarray(at, end));
    at = end;
  }
  return join(parts);
}

// PNG: drop text, EXIF and time chunks. Each chunk is length (4) + type (4) + data + CRC (4).
const PNG_DROP = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

function stripPng(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= b.length) {
    const len = u32be(b, at);
    const type = ascii(b, at + 4, 4);
    const end = at + 12 + len;
    if (end > b.length) throw new Malformed("png: bad chunk length");
    if (!PNG_DROP.has(type)) parts.push(b.subarray(at, end));
    at = end;
    if (type === "IEND") break;
  }
  return join(parts);
}

// WebP: drop the EXIF and XMP chunks, clear their flags in VP8X, and fix the RIFF size.
function stripWebp(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let at = 12;
  const riffEnd = Math.min(b.length, 8 + u32le(b, 4));
  while (at + 8 <= riffEnd) {
    const type = ascii(b, at, 4);
    const len = u32le(b, at + 4);
    const end = at + 8 + len + (len & 1);
    if (at + 8 + len > b.length) throw new Malformed("webp: bad chunk length");
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = b.slice(at, Math.min(end, b.length));
      if (type === "VP8X" && chunk.length > 8) chunk[8] &= ~(0x08 | 0x04); // EXIF and XMP present
      parts.push(chunk);
    }
    at = end;
  }
  const body = join(parts);
  const head = new Uint8Array(12);
  head.set(b.subarray(0, 12));
  const size = body.length + 4;
  head.set([size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >>> 24) & 0xff], 4);
  return join([head, body]);
}

/** The image without its hidden data, or null when it isn't a well-formed JPEG, PNG or WebP. */
export function stripMetadata(b: Uint8Array): { kind: ImageKind; bytes: Uint8Array } | null {
  const kind = sniffImage(b);
  if (!kind) return null;
  try {
    return { kind, bytes: kind === "jpeg" ? stripJpeg(b) : kind === "png" ? stripPng(b) : stripWebp(b) };
  } catch (e) {
    if (e instanceof Malformed) return null;
    throw e;
  }
}
