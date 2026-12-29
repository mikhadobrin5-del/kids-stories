// An MP4 plays as soon as the browser has its index (the "moov" box). fal's composer writes the index at the end of the
// file, so a browser first has to ask for the end of the film and only then for its beginning: seconds of a still
// picture. This moves the index to the front. Nothing is re-encoded: the picture and the sound stay byte for byte.

type Box = { type: string; at: number; size: number };

function boxes(b: DataView, from: number, to: number): Box[] | null {
  const out: Box[] = [];
  for (let at = from; at < to; ) {
    if (at + 8 > to) return null;
    let size = b.getUint32(at);
    const type = String.fromCharCode(b.getUint8(at + 4), b.getUint8(at + 5), b.getUint8(at + 6), b.getUint8(at + 7));
    if (size === 1) size = at + 16 <= to ? Number(b.getBigUint64(at + 8)) : 0; // a 64-bit size follows the type
    else if (size === 0) size = to - at; // up to the end
    if (size < 8 || at + size > to) return null;
    out.push({ type, at, size });
    at += size;
  }
  return out;
}

const HOLDERS = new Set(["trak", "mdia", "minf", "stbl"]);

/** Adds `shift` to every sample address below `box` that points into the moved part of the file. False: can't be done. */
function shiftAddresses(moov: DataView, from: number, to: number, shift: number, moved: (address: number) => boolean): boolean {
  const inside = boxes(moov, from, to);
  if (!inside) return false;
  for (const { type, at, size } of inside) {
    if (type === "cmov") return false; // a compressed index
    if (HOLDERS.has(type) && !shiftAddresses(moov, at + 8, at + size, shift, moved)) return false;
    if (type !== "stco" && type !== "co64") continue;
    const width = type === "stco" ? 4 : 8;
    const count = moov.getUint32(at + 12);
    if (16 + count * width > size) return false;
    for (let i = 0, p = at + 16; i < count; i++, p += width) {
      const address = width === 4 ? moov.getUint32(p) : Number(moov.getBigUint64(p));
      if (!moved(address)) continue;
      if (width === 8) moov.setBigUint64(p, BigInt(address + shift));
      else if (address + shift > 0xffffffff) return false;
      else moov.setUint32(p, address + shift);
    }
  }
  return true;
}

/** The same film with its index in front, or the bytes as they came when there is nothing to move or to understand. */
export function faststart(film: Uint8Array): Uint8Array {
  const top = boxes(new DataView(film.buffer, film.byteOffset, film.byteLength), 0, film.byteLength);
  const index = top?.find((x) => x.type === "moov");
  const media = top?.find((x) => x.type === "mdat");
  if (!top || !index || !media || index.at < media.at || top.some((x) => x.type === "moof")) return film;
  const moov = film.slice(index.at, index.at + index.size);
  // An index that states no size ("up to the end of the file") would swallow the film once it is in front of it.
  if (new DataView(moov.buffer).getUint32(0) !== index.size) return film;
  const moved = (address: number) => address >= media.at && address < index.at;
  if (!shiftAddresses(new DataView(moov.buffer), 8, moov.length, index.size, moved)) return film;
  const out = new Uint8Array(film.length);
  out.set(film.subarray(0, media.at), 0);
  out.set(moov, media.at);
  out.set(film.subarray(media.at, index.at), media.at + index.size);
  out.set(film.subarray(index.at + index.size), index.at + index.size);
  return out;
}
