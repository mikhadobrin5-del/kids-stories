import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sniffImage, stripMetadata } from "@/lib/image-meta";

// Synthetic 16 × 12 pictures made with Pillow: an EXIF block (camera maker, orientation, GPS position), XMP, a
// comment or text chunk. None of it may survive; the picture itself must.
const file = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/${name}`));
const has = (b: Uint8Array, text: string) => Buffer.from(b).includes(Buffer.from(text));
const SECRETS = ["PhoneMaker", "secret", "owner", "Exif"];

describe("hidden photo data is removed on the server (task 10)", () => {
  it("JPEG: EXIF (GPS), XMP and comments go; JFIF, the colour profile and the image stay", () => {
    const src = file("exif.jpg");
    expect(SECRETS.filter((s) => has(src, s))).toEqual(SECRETS);
    const out = stripMetadata(src)!;
    expect(out.kind).toBe("jpeg");
    expect(SECRETS.filter((s) => has(out.bytes, s))).toEqual([]);
    expect(has(out.bytes, "JFIF")).toBe(true);
    expect(has(out.bytes, "ICC_PROFILE")).toBe(true);
    const scan = (b: Uint8Array) => Buffer.from(b).subarray(Buffer.from(b).indexOf(Buffer.from([0xff, 0xda])));
    expect(scan(out.bytes).equals(scan(src))).toBe(true); // the picture data, byte for byte
    expect([...out.bytes.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  });

  it("PNG: text and EXIF chunks go, the picture chunks stay", () => {
    const out = stripMetadata(file("meta.png"))!;
    expect(out.kind).toBe("png");
    expect(SECRETS.filter((s) => has(out.bytes, s))).toEqual([]);
    for (const chunk of ["IHDR", "IDAT", "IEND"]) expect(has(out.bytes, chunk)).toBe(true);
  });

  it("WebP: EXIF and XMP chunks go, their flags are cleared and the size is right", () => {
    const out = stripMetadata(file("meta.webp"))!;
    expect(out.kind).toBe("webp");
    expect(SECRETS.filter((s) => has(out.bytes, s))).toEqual([]);
    const b = Buffer.from(out.bytes);
    expect(b.readUInt32LE(4)).toBe(b.length - 8);
    expect(b.subarray(12, 16).toString()).toBe("VP8X");
    expect(b[20] & 0x0c).toBe(0);
  });

  it("knows a file by its bytes, not its name or claimed type", () => {
    expect(sniffImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(stripMetadata(new TextEncoder().encode("<html>"))).toBeNull();
    expect(stripMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toBeNull(); // a segment longer than the file
  });
});
