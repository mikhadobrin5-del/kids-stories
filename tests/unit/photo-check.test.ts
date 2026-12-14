import { describe, expect, it } from "vitest";
import {
  BLURRY,
  DARK_LUMA,
  blurEffect,
  checkPhoto,
  clampView,
  cropOf,
  cropPixels,
  grayOf,
  isHeic,
  isWhole,
  rotatedSize,
  wholePhoto,
} from "@/lib/photo-check";

// The same test picture as the reference values below were computed on with scikit-image 0.26
// (measure.blur_effect(img, h_size=11); blurred with scipy.ndimage.uniform_filter, mode "reflect").
function pattern(w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) g[y * w + x] = 0.5 + 0.25 * Math.sin(x * 0.3) * Math.cos(y * 0.17) + ((((x * 7 + y * 13) % 17) / 17) - 0.5) * 0.2;
  return g;
}
function box(g: Float32Array, w: number, h: number, r: number): Float32Array {
  const ref = (i: number, n: number) => (i < 0 ? -i - 1 : i >= n ? 2 * n - i - 1 : i);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) s += g[ref(y + dy, h) * w + ref(x + dx, w)];
      out[y * w + x] = s / (2 * r + 1) ** 2;
    }
  return out;
}

describe("local photo checks (task 10)", () => {
  it("the blur metric matches scikit-image's blur_effect", () => {
    const p = pattern(64, 48);
    expect(blurEffect(p, 64, 48)).toBeCloseTo(0.597425617809164, 4);
    expect(blurEffect(box(p, 64, 48, 1), 64, 48)).toBeCloseTo(0.7250449380145365, 4);
    expect(blurEffect(box(p, 64, 48, 2), 64, 48)).toBeCloseTo(0.8050801670200691, 4);
  });

  it("flags blurry, dark, small and wide photos, each on its own", () => {
    const w = 96;
    const h = 72;
    const sharp = new Float32Array(w * h).map((_, i) => ((Math.floor((i % w) / 12) + Math.floor(i / w / 12)) % 2 ? 0.8 : 0.3)); // 12-px squares
    const ok = checkPhoto({ width: 900, height: 1200 }, sharp, w, h);
    expect(ok).toMatchObject({ small: false, dark: false, blurry: false, wide: false });
    expect(checkPhoto({ width: 900, height: 1200 }, box(sharp, w, h, 3), w, h).blurry).toBe(true);
    expect(checkPhoto({ width: 900, height: 1200 }, sharp.map((v) => v / 4), w, h).dark).toBe(true);
    expect(checkPhoto({ width: 600, height: 800 }, sharp, w, h).small).toBe(true);
    expect(checkPhoto({ width: 1600, height: 900 }, sharp, w, h).wide).toBe(true);
    expect(BLURRY).toBeGreaterThan(0.5);
    expect(DARK_LUMA).toBeLessThan(0.3);
  });

  it("reads brightness like scikit-image's rgb2gray", () => {
    const g = grayOf(new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]), 2, 2);
    expect([...g].map((v) => +v.toFixed(4))).toEqual([0.2125, 0.7154, 0.0721, 1]);
  });

  it("recognises HEIC by type, name or its first bytes", () => {
    expect(isHeic("IMG_0001.HEIC", "")).toBe(true);
    expect(isHeic("photo", "image/heif")).toBe(true);
    const head = new Uint8Array([0, 0, 0, 24, ...[..."ftypheic"].map((c) => c.charCodeAt(0))]);
    expect(isHeic("download", "application/octet-stream", head)).toBe(true);
    expect(isHeic("a.jpg", "image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]))).toBe(false);
  });
});

describe("crop geometry (task 10)", () => {
  it("zoom 1 on a portrait 3:4 photo keeps the whole photo", () => {
    const c = cropOf({ zoom: 1, cx: 0.5, cy: 0.5 }, 900, 1200, 0);
    expect(c.x).toBeCloseTo(0);
    expect(c.w).toBeCloseTo(1);
    expect(c.h).toBeCloseTo(1);
    expect(isWhole(c)).toBe(true);
  });

  it("a landscape photo is cropped to a 3:4 portrait that stays inside the photo", () => {
    const c = cropOf({ zoom: 1, cx: 0.95, cy: 0.5 }, 1600, 900, 0);
    const px = cropPixels(c, 1600, 900);
    expect(px.h).toBeCloseTo(900);
    expect(px.w).toBeCloseTo(675);
    expect(px.x + px.w).toBeCloseTo(1600); // pushed back inside
    expect(isWhole(c)).toBe(false);
  });

  it("zooming in keeps a smaller part, centred where asked", () => {
    const c = cropOf({ zoom: 2, cx: 0.5, cy: 0.3 }, 900, 1200, 0);
    expect(c.w).toBeCloseTo(0.5);
    expect(c.h).toBeCloseTo(0.5);
    expect(c.y).toBeCloseTo(0.05);
    expect(clampView({ zoom: 99, cx: 0.5, cy: 0.5 }, 900, 1200).zoom).toBe(5);
    expect(clampView({ zoom: 0.2, cx: Number.NaN, cy: 2 }, 900, 1200)).toEqual({ zoom: 1, cx: 0.5, cy: 0.5 });
  });

  it("a quarter turn swaps the sides", () => {
    expect(rotatedSize(1600, 900, 90)).toEqual({ w: 900, h: 1600 });
    const px = cropPixels(cropOf({ zoom: 1, cx: 0.5, cy: 0.5 }, 900, 1600, 90), 1600, 900);
    expect(px.w).toBeCloseTo(900);
    expect(px.h).toBeCloseTo(1200);
    expect(wholePhoto(90)).toEqual({ rotate: 90, x: 0, y: 0, w: 1, h: 1 });
  });
});
