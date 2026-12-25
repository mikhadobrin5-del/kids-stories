import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpeg from "ffmpeg-static";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { faststart } from "@/lib/faststart";

const bin = ffmpeg as unknown as string;
let dir = "";
const file = (name: string) => path.join(dir, name);
const run = (...args: string[]) => execFileSync(bin, ["-y", "-loglevel", "error", ...args], { encoding: "utf8" });
/** A second of picture and sound, as fal's composer writes it: the index after the film. */
const film = (name: string, ...extra: string[]) => {
  run("-f", "lavfi", "-i", "testsrc=s=320x180:r=24:d=1", "-f", "lavfi", "-i", "sine=f=440:d=1", "-pix_fmt", "yuv420p", ...extra, file(name));
  return new Uint8Array(readFileSync(file(name)));
};
const order = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: string[] = [];
  for (let at = 0; at < b.length; at += v.getUint32(at)) out.push(String.fromCharCode(...b.slice(at + 4, at + 8)));
  return out;
};
/** What a player decodes: a checksum of every frame and every bit of sound. */
const decoded = (b: Uint8Array, name: string) => {
  writeFileSync(file(name), b);
  return run("-xerror", "-i", file(name), "-map", "0", "-f", "framemd5", "-");
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "faststart-test-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("faststart: a film whose index comes first", () => {
  it("moves the index in front of the film, and every frame and sound stays the same", () => {
    const before = film("late.mp4");
    expect(order(before).indexOf("moov")).toBeGreaterThan(order(before).indexOf("mdat"));
    const after = faststart(before);
    expect(order(after).indexOf("moov")).toBeLessThan(order(after).indexOf("mdat"));
    expect(after.length).toBe(before.length);
    const was = decoded(before, "a.mp4");
    expect(was.split("\n").length).toBeGreaterThan(40);
    expect(decoded(after, "b.mp4")).toBe(was);
  });

  it("leaves alone a film that already starts fast, one in fragments, and anything it can't read", () => {
    const fast = film("fast.mp4", "-movflags", "+faststart");
    const pieces = film("pieces.mp4", "-movflags", "frag_keyframe+empty_moov");
    const late = film("late2.mp4");
    for (const b of [fast, pieces, late.slice(0, late.length - 50), new Uint8Array([1, 2, 3]), new Uint8Array()]) expect(faststart(b)).toBe(b);
  });
});
