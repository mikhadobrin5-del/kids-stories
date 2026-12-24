// Task 10: everything that happens to a photo on the family's own device before it is uploaded. Browser only.
//
// A chosen photo is decoded once (turned the right way up by its EXIF orientation), HEIC is converted when the browser
// can't open it, and a working copy is kept: a JPEG of at most WORK_PX, re-encoded on a canvas, so it carries no
// hidden data (GPS, camera, time) from here on. The crop dialog, the checks and the final upload all start from it.

import { CHECK_PX, type Checks, type Crop, SMALL_CROP_PX, SMALL_PX, checkPhoto, cropPixels, grayOf, isHeic, isWhole } from "@/lib/photo-check";

export const WORK_PX = 2048;
export const UPLOAD_PX = 1600;

export type Decoded = CanvasImageSource & { width: number; height: number; close?: () => void };

export class PhotoError extends Error {
  constructor(
    readonly reason: "heic" | "unreadable",
    message: string,
  ) {
    super(message);
  }
}

export const HEIC_HELP =
  "This iPhone photo (HEIC) couldn't be opened here. Choose it again from your photo library on the phone (it's converted for you), or save it as JPG first.";
const UNREADABLE = "This photo couldn't be opened. Please choose a JPG, PNG or WebP photo.";

/** Decodes a picture, upright (EXIF orientation applied). Throws if this browser can't read it. */
export async function decode(blob: Blob): Promise<Decoded> {
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    // Some browsers can't decode via createImageBitmap (or its options); an <img> also applies the orientation.
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
}

const release = (img: Decoded) => {
  if (typeof img.close === "function") img.close();
};

/** HEIC to JPEG in the browser, for browsers that can't open HEIC themselves (Chrome, Edge, Firefox). Loaded only then. */
async function fromHeic(file: Blob): Promise<Blob> {
  const { default: heic2any } = await import("heic2any");
  const out = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.92 });
  return Array.isArray(out) ? out[0] : out;
}

/** Draws the kept part (crop and rotation) of a picture onto a canvas whose long side is at most `maxPx`. */
export function draw(img: Decoded, crop: Crop | null | undefined, maxPx: number): HTMLCanvasElement {
  const c = crop ?? { rotate: 0, x: 0, y: 0, w: 1, h: 1 };
  const px = cropPixels(c, img.width, img.height);
  const k = Math.min(1, maxPx / Math.max(px.w, px.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(px.w * k));
  canvas.height = Math.max(1, Math.round(px.h * k));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(k, k);
  ctx.translate(-px.x, -px.y);
  // The rotated photo occupies (0, 0)–(rw, rh); draw the upright photo turned about its centre.
  const turned = c.rotate % 180 !== 0;
  const rw = turned ? img.height : img.width;
  const rh = turned ? img.width : img.height;
  ctx.translate(rw / 2, rh / 2);
  ctx.rotate((c.rotate * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return canvas;
}

const toJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not prepare this photo."))), "image/jpeg", quality));

/** The checks on the kept part: resolution (in the photo's own pixels), brightness, sharpness, shape. */
export function analyse(img: Decoded, crop?: Crop | null): Checks {
  const px = crop ? cropPixels(crop, img.width, img.height) : { w: img.width, h: img.height };
  const canvas = draw(img, crop, CHECK_PX);
  const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  const r = checkPhoto({ width: px.w, height: px.h }, grayOf(data, canvas.width, canvas.height), canvas.width, canvas.height);
  return { small: r.small, dark: r.dark, blurry: r.blurry, wide: r.wide && isWhole(crop) };
}

/** `short`: the original photo's shorter side, in its own pixels (the working copy may be smaller). */
export type Prepared = { file: File; width: number; height: number; short: number; checks: Checks; heic: boolean };

/**
 * Opens a chosen photo and keeps an upright JPEG working copy of it. HEIC that the browser can't open is converted
 * here; if even that fails the family gets HEIC_HELP, a way that works.
 */
export async function prepare(file: File): Promise<Prepared> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer().catch(() => new ArrayBuffer(0)));
  const heic = isHeic(file.name, file.type, head);
  let img: Decoded;
  let converted = false;
  try {
    img = await decode(file); // Safari opens HEIC itself
  } catch {
    if (!heic) throw new PhotoError("unreadable", UNREADABLE);
    try {
      img = await decode(await fromHeic(file));
      converted = true;
    } catch {
      throw new PhotoError("heic", HEIC_HELP);
    }
  }
  try {
    const canvas = draw(img, null, WORK_PX);
    const blob = await toJpeg(canvas, 0.92);
    return {
      file: new File([blob], "photo.jpg", { type: "image/jpeg" }),
      width: canvas.width,
      height: canvas.height,
      short: Math.min(img.width, img.height),
      checks: analyse(img),
      heic: converted,
    };
  } finally {
    release(img);
  }
}

/** The JPEG that is uploaded: the kept part of the working copy, at most UPLOAD_PX on the long side. */
export async function forUpload(file: Blob, crop?: Crop | null): Promise<Blob> {
  const img = await decode(file);
  try {
    return await toJpeg(draw(img, crop, UPLOAD_PX), 0.9);
  } finally {
    release(img);
  }
}

/** A small preview of the kept part, and its checks (after a crop). */
export async function previewOf(file: Blob, crop: Crop | null, originalShort: number): Promise<{ url: string; checks: Checks }> {
  const img = await decode(file);
  try {
    const checks = analyse(img, crop);
    // The kept part's resolution in the original photo's pixels: the working copy may be smaller than the original.
    const scale = originalShort / Math.min(img.width, img.height);
    const px = crop ? cropPixels(crop, img.width, img.height) : { w: img.width, h: img.height };
    checks.small = Math.min(px.w, px.h) * scale < (crop ? SMALL_CROP_PX : SMALL_PX);
    const blob = await toJpeg(draw(img, crop, 720), 0.85);
    return { url: URL.createObjectURL(blob), checks };
  } finally {
    release(img);
  }
}
