import "server-only";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { falClient } from "@/lib/ai";
import { kv } from "@/lib/kv";
import { runFfmpeg } from "@/lib/trailer-render";

// The story's soundtrack cut to one movie's length. fal's compose plays an audio file to its end whatever `duration`
// says (seen on a real compose, 24.12.2026: a 50 s film came back 90 s long, its last frame frozen under the music),
// so the music it gets must already be as long as the picture. No family data: one cut is reused by every movie of
// the same length, and it stays on fal next to the full soundtrack.

/** How long the music takes to fade away at the end of the movie. */
export const FADE_OUT_MS = 2500;

export const fitArgs = (from: string, to: string, ms: number): string[] => [
  ...["-y", "-loglevel", "error", "-i", from, "-vn", "-map_metadata", "-1"],
  ...["-t", (ms / 1000).toFixed(3), "-af", `afade=t=out:st=${((ms - FADE_OUT_MS) / 1000).toFixed(3)}:d=${FADE_OUT_MS / 1000}`],
  ...["-c:a", "libmp3lame", "-b:a", "160k", to],
];

/** The soundtrack at `url`, cut to `ms` with a fade-out: made once, then remembered. */
export async function fitMusic(url: string, ms: number): Promise<string> {
  const key = `music-fit:v1:${createHash("sha256").update(url).digest("hex").slice(0, 32)}:${ms}`;
  const known = await kv().get(key);
  if (known) return known;
  const dir = await mkdtemp(path.join(tmpdir(), "music-"));
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`soundtrack: ${r.status}`);
    const [from, to] = [path.join(dir, "full.mp3"), path.join(dir, "fit.mp3")];
    await writeFile(from, new Uint8Array(await r.arrayBuffer()));
    await runFfmpeg(fitArgs(from, to, ms), 40_000);
    const fit = await falClient().storage.upload(new Blob([new Uint8Array(await readFile(to))], { type: "audio/mpeg" }), { lifecycle: { expiresIn: "never" } });
    await kv().set(key, fit);
    return fit;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
