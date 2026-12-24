import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";

const { uploads } = vi.hoisted(() => ({ uploads: [] as Blob[] }));
vi.mock("@/lib/ai", () => ({
  falClient: () => ({ storage: { upload: async (b: Blob) => `https://v3.fal.media/files/fit-${uploads.push(b)}.mp3` } }),
}));
import { fitMusic } from "@/lib/music-fit";

const SONG = "https://v3.fal.media/files/song.mp3";
const realFetch = globalThis.fetch;
let dir = "";
beforeAll(() => {
  setKvForTests(new MemoryKv());
  dir = mkdtempSync(path.join(tmpdir(), "fit-test-"));
  execFileSync(ffmpegStatic!, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=440:d=90", path.join(dir, "song.mp3")]);
  globalThis.fetch = (async () => new Response(new Uint8Array(readFileSync(path.join(dir, "song.mp3"))))) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  setKvForTests(null);
  rmSync(dir, { recursive: true, force: true });
});

describe("a movie's soundtrack is as long as the movie", () => {
  it("cuts the 90 s soundtrack to the film with a fade-out, once per length", async () => {
    const url = await fitMusic(SONG, 55_000);
    const pcm = execFileSync(ffmpegStatic!, ["-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], {
      input: new Uint8Array(await uploads[0].arrayBuffer()),
      maxBuffer: 1 << 24,
    });
    expect(pcm.length / 2 / 8000).toBeCloseTo(55, 0); // the composed film is as long as its longest track
    const peak = (from: number, to: number) => {
      let m = 0;
      for (let i = Math.round(from * 8000); i < Math.round(to * 8000); i++) m = Math.max(m, Math.abs(pcm.readInt16LE(i * 2)));
      return m;
    };
    expect(peak(54.8, 54.95)).toBeLessThan(peak(40, 41) / 4);
    expect(await fitMusic(SONG, 55_000)).toBe(url); // remembered
    expect(uploads).toHaveLength(1);
    expect(await fitMusic(SONG, 50_000)).not.toBe(url);
  });
});
