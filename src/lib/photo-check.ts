// Task 10 (audit §04, §18): the checks a photo gets on the family's own device, before anything is uploaded, and the
// geometry of the crop. Pure functions on plain arrays, so they run in the browser and in tests alike.
//
// Every check is a hint with a concrete fix, never a block: the family may only have this one photo.

/** A shorter side below this is too little detail for a good likeness (measured on the part that is kept). */
export const SMALL_PX = 700;
/** The same for a crop: a part cropped to just the child carries its face larger, so fewer pixels do. */
export const SMALL_CROP_PX = 480;
/** The long side the checks look at: what the picture models see is about this sharp. */
export const CHECK_PX = 512;
/** Mean brightness (0–1) below this reads as a dark photo. */
export const DARK_LUMA = 0.2;
/**
 * Blur effect (0 sharp … 1 very blurry) above this reads as blurry. Calibrated on photos at 512 px: sharp ones score
 * 0.28–0.40, a Gaussian blur of 1.5 px 0.47–0.62, of 2 px 0.55–0.69, of 3 px 0.69–0.81.
 */
export const BLURRY = 0.62;

export type Checks = { small: boolean; dark: boolean; blurry: boolean; wide: boolean };

/** Grayscale (Rec. 709 luma, 0–1) of RGBA pixels, as scikit-image's rgb2gray. */
export function grayOf(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0, p = 0; i < g.length; i++, p += 4) g[i] = (0.2125 * rgba[p] + 0.7154 * rgba[p + 1] + 0.0721 * rgba[p + 2]) / 255;
  return g;
}

export function meanOf(g: Float32Array): number {
  let s = 0;
  for (let i = 0; i < g.length; i++) s += g[i];
  return g.length ? s / g.length : 0;
}

// scipy's "reflect" border: … c b a | a b c … d | d c b …
const reflect = (i: number, n: number): number => {
  while (i < 0 || i >= n) i = i < 0 ? -i - 1 : 2 * n - i - 1;
  return i;
};

/**
 * The no-reference blur metric of Crete et al. (2007), as scikit-image's measure.blur_effect (h_size 11): how much of
 * the image's edge strength survives blurring it again. A sharp photo loses a lot, a blurry one almost nothing.
 * The worse of the two directions counts.
 */
export function blurEffect(g: Float32Array, w: number, h: number, size = 11): number {
  if (w < 5 || h < 5) return 0;
  const r = Math.floor(size / 2);
  const at = (img: Float32Array, x: number, y: number) => img[y * w + x];
  let worst = 0;
  for (const axis of [0, 1] as const) {
    // A running box filter of `size` along the axis (rows for axis 0, columns for axis 1).
    const f = new Float32Array(w * h);
    const [len, other] = axis === 0 ? [h, w] : [w, h];
    for (let o = 0; o < other; o++) {
      const px = (k: number) => (axis === 0 ? g[reflect(k, len) * w + o] : g[o * w + reflect(k, len)]);
      let s = 0;
      for (let k = -r; k <= r; k++) s += px(k);
      for (let k = 0; k < len; k++) {
        f[axis === 0 ? k * w + o : o * w + k] = s / size;
        s += px(k + r + 1) - px(k - r);
      }
    }
    // Sobel along the axis (derivative along it, [1 2 1] smoothing across it), on the inner pixels only.
    const sobel = (img: Float32Array, x: number, y: number) =>
      axis === 0
        ? at(img, x - 1, y + 1) + 2 * at(img, x, y + 1) + at(img, x + 1, y + 1) - at(img, x - 1, y - 1) - 2 * at(img, x, y - 1) - at(img, x + 1, y - 1)
        : at(img, x + 1, y - 1) + 2 * at(img, x + 1, y) + at(img, x + 1, y + 1) - at(img, x - 1, y - 1) - 2 * at(img, x - 1, y) - at(img, x - 1, y + 1);
    let m1 = 0;
    let m2 = 0;
    for (let y = 2; y < h - 1; y++)
      for (let x = 2; x < w - 1; x++) {
        const sharp = Math.max(1e-10, Math.abs(sobel(g, x, y)));
        const soft = Math.max(1e-10, Math.abs(sobel(f, x, y)));
        m1 += sharp;
        m2 += Math.max(0, sharp - soft);
      }
    if (m1 > 0) worst = Math.max(worst, Math.abs(m1 - m2) / m1);
  }
  return worst;
}

/**
 * What to tell the family about a photo. `size` is the kept part in the photo's own pixels; `g` its grayscale at
 * up to CHECK_PX on the long side.
 */
export function checkPhoto(size: { width: number; height: number }, g: Float32Array, w: number, h: number): Checks & { luma: number; blur: number } {
  const luma = meanOf(g);
  const blur = blurEffect(g, w, h);
  return {
    small: Math.min(size.width, size.height) < SMALL_PX,
    dark: luma < DARK_LUMA,
    blurry: blur > BLURRY,
    // A wide photo is often a group or a far-away shot: offer a crop to just the child.
    wide: size.width > size.height * 1.25,
    luma,
    blur,
  };
}

/** HEIC/HEIF (iPhone's own format): by type, by name, or by the file's first bytes ("ftyp" + an HEIF brand). */
export function isHeic(name: string, type: string, head?: Uint8Array): boolean {
  if (/^image\/hei[cf](-sequence)?$/i.test(type) || /\.(heic|heif)$/i.test(name)) return true;
  if (!head || head.length < 12) return false;
  const tag = String.fromCharCode(...head.slice(4, 12));
  return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(tag);
}

// ——— Crop ———
// The crop frame is portrait 3:4, like the photo slots. A view is the frame's centre (cx, cy, as fractions of the
// rotated photo) and a zoom (1 = the photo just covers the frame). A crop is the kept rectangle as fractions of the
// rotated photo, with the rotation (clockwise quarter turns).

export const FRAME_ASPECT = 3 / 4;
export const MAX_ZOOM = 5;
export type Rotation = 0 | 90 | 180 | 270;
export type View = { zoom: number; cx: number; cy: number };
export type Crop = { rotate: Rotation; x: number; y: number; w: number; h: number };

export const rotatedSize = (w: number, h: number, rotate: Rotation) => (rotate % 180 ? { w: h, h: w } : { w, h });

/** The kept part's size as fractions of the rotated photo (rw × rh) at this zoom. */
function extent(rw: number, rh: number, zoom: number): { nw: number; nh: number } {
  const s0 = Math.max(1 / rw, 1 / FRAME_ASPECT / rh); // the frame is 1 wide and 1/FRAME_ASPECT tall
  const z = Math.min(MAX_ZOOM, Math.max(1, zoom));
  return { nw: 1 / (s0 * z) / rw, nh: 1 / FRAME_ASPECT / (s0 * z) / rh };
}

/** The same view, kept inside the photo: the frame is always covered. */
export function clampView(v: View, rw: number, rh: number): View {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, Number.isFinite(v.zoom) ? v.zoom : 1));
  const { nw, nh } = extent(rw, rh, zoom);
  const clamp = (c: number, half: number) => Math.min(1 - half, Math.max(half, Number.isFinite(c) ? c : 0.5));
  return { zoom, cx: clamp(v.cx, nw / 2), cy: clamp(v.cy, nh / 2) };
}

export function cropOf(v: View, rw: number, rh: number, rotate: Rotation): Crop {
  const c = clampView(v, rw, rh);
  const { nw, nh } = extent(rw, rh, c.zoom);
  return { rotate, x: c.cx - nw / 2, y: c.cy - nh / 2, w: nw, h: nh };
}

/** The crop in the rotated photo's pixels. */
export function cropPixels(c: Crop, w: number, h: number): { x: number; y: number; w: number; h: number } {
  const r = rotatedSize(w, h, c.rotate);
  return { x: c.x * r.w, y: c.y * r.h, w: c.w * r.w, h: c.h * r.h };
}

/** A crop that keeps everything (only a rotation). */
export const wholePhoto = (rotate: Rotation = 0): Crop => ({ rotate, x: 0, y: 0, w: 1, h: 1 });

export const isWhole = (c: Crop | undefined | null) => !c || (c.x <= 1e-6 && c.y <= 1e-6 && c.w >= 1 - 1e-6 && c.h >= 1 - 1e-6);
