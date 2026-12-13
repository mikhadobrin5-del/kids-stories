import { describe, expect, it } from "vitest";
import { MAX_PHOTOS, isRef, readPhotoRefs } from "@/lib/storage";

const fal = "https://v3.fal.media/files/a.jpg";

describe("isRef", () => {
  it("accepts our bucket keys and fal URLs only", () => {
    expect(isRef("b2:photos/0123456789abcdef0123.jpg")).toBe(true);
    expect(isRef("b2:previews/0123456789abcdef0123.mp4")).toBe(true);
    expect(isRef(fal)).toBe(true);
    expect(isRef("b2:secrets/0123456789abcdef0123.jpg")).toBe(false);
    expect(isRef("b2:photos/../x.jpg")).toBe(false);
    expect(isRef("https://example.com/a.jpg")).toBe(false);
    expect(isRef("x".repeat(500))).toBe(false);
  });
});

describe("readPhotoRefs", () => {
  it("takes 1 to 4 photos, or the older single photoRef", () => {
    expect(readPhotoRefs({ photoRefs: [fal] })).toEqual([fal]);
    expect(readPhotoRefs({ photoRef: fal })).toEqual([fal]);
    expect(readPhotoRefs({ photoRefs: Array(MAX_PHOTOS).fill(fal) })).toHaveLength(4);
  });
  it("refuses none, too many, or foreign URLs", () => {
    expect(readPhotoRefs({ photoRefs: [] })).toBeNull();
    expect(readPhotoRefs({ photoRefs: Array(MAX_PHOTOS + 1).fill(fal) })).toBeNull();
    expect(readPhotoRefs({ photoRefs: ["https://example.com/a.jpg"] })).toBeNull();
    expect(readPhotoRefs(null)).toBeNull();
  });
});
