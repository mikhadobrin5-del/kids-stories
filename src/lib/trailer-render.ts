import "server-only";
import { spawn } from "node:child_process";
import { chmod, copyFile, stat } from "node:fs/promises";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";

// Task 13: the free trailer as an MP4 made on the server, so the family can close the page while it is made and
// open it on any device. The browser draws what only it can draw the way the trailer looks (the title card, the end
// card and each scene's caption layer, in the site's fonts) and mixes the soundtrack; the server animates the scene
// pictures (the same slow zoom and pan as the trailer), plays the teaser clip, crossfades everything and encodes
// H.264/AAC with faststart (plays on phones, starts before it has fully downloaded).

export const W = 1280;
export const H = 720;
export const FPS = 30;
/** Crossfade between two segments, as in the trailer. */
export const FADE_MS = 800;
/** A caption fades in from 0.5 s to 1.1 s into its scene, as in the trailer. */
const CAPTION_IN = 0.5;
const CAPTION_FADE = 0.6;

export type Segment =
  /** A full frame drawn by the browser (title card, end card). */
  | { kind: "card"; image: string; ms: number }
  /** A scene picture with the slow zoom (in on even scenes, out on odd ones) and pan, under its caption layer. */
  | { kind: "still"; image: string; overlay: string; ms: number; zoomIn: boolean }
  /** The teaser clip, cover-cropped to 16:9, under its caption layer. */
  | { kind: "clip"; video: string; overlay: string; ms: number };

/** `ms` is how long a segment holds the screen; it also plays under the next one's crossfade (FADE_MS). */
export type Plan = { segments: Segment[]; audio: string };

const s3 = (ms: number) => (ms / 1000).toFixed(3);
export const totalMs = (plan: Plan) => plan.segments.reduce((a, s) => a + s.ms, 0);

/**
 * The ffmpeg arguments for a plan whose inputs are local files (`files` maps each input name to its path).
 * Segment k starts at the sum of the earlier ones' `ms` and lasts `ms` plus the crossfade (the last one: `ms`).
 */
export function ffmpegArgs(plan: Plan, files: (name: string) => string, out: string): string[] {
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-nostdin"];
  const graph: string[] = [];
  let inputs = 0;
  const input = (...a: string[]) => {
    args.push(...a);
    return inputs++;
  };
  const tb = `fps=${FPS},format=yuv420p,setsar=1,settb=1/${FPS}`;
  const n = plan.segments.length;
  let at = 0;
  const starts: number[] = [];
  plan.segments.forEach((sg, k) => {
    starts.push(at);
    const len = sg.ms + (k < n - 1 ? FADE_MS : 0);
    at += sg.ms;
    if (sg.kind === "card") {
      const i = input("-loop", "1", "-t", s3(len), "-i", files(sg.image));
      graph.push(`[${i}:v]scale=${W}:${H},${tb}[s${k}]`);
      return;
    }
    let base: string;
    if (sg.kind === "clip") {
      const i = input("-i", files(sg.video));
      // Its last frame holds if the scene is longer than the clip.
      base =
        `[${i}:v]fps=${FPS},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,` +
        `tpad=stop_mode=clone:stop_duration=${s3(len)},trim=duration=${s3(len)},setpts=PTS-STARTPTS`;
    } else {
      const i = input("-i", files(sg.image));
      const frames = Math.max(1, Math.round((len / 1000) * FPS));
      const p = `on/${frames}`;
      const zoom = sg.zoomIn ? `1.04+0.12*${p}` : `1.16-0.12*${p}`;
      const pan = `${sg.zoomIn ? -1 : 1}*(2*${p}-1)*0.85`;
      // Cover-crop to 16:9 at twice the size (a smoother zoom), then zoom and pan inside it.
      base =
        `[${i}:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},` +
        `zoompan=z='${zoom}':x='(iw-iw/zoom)/2*(1-(${pan}))':y='(ih-ih/zoom)/2':d=${frames}:s=${W}x${H}:fps=${FPS},setsar=1`;
    }
    const o = input("-loop", "1", "-t", s3(len), "-i", files(sg.overlay));
    graph.push(`${base}[b${k}]`);
    graph.push(`[${o}:v]fps=${FPS},format=rgba,fade=t=in:st=${CAPTION_IN}:d=${CAPTION_FADE}:alpha=1[c${k}]`);
    graph.push(`[b${k}][c${k}]overlay=0:0:shortest=1,${tb}[s${k}]`);
  });
  const total = at;
  let prev = "s0";
  for (let k = 1; k < n; k++) {
    const out = k === n - 1 ? "v" : `x${k}`;
    graph.push(`[${prev}][s${k}]xfade=transition=fade:duration=${s3(FADE_MS)}:offset=${s3(starts[k])}[${out}]`);
    prev = out;
  }
  if (n === 1) graph.push(`[s0]null[v]`);
  const a = input("-i", files(plan.audio));
  graph.push(`[${a}:a]aresample=48000,apad,atrim=duration=${s3(total)},aformat=channel_layouts=stereo[a]`);
  args.push(
    "-filter_complex",
    graph.join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "22",
    "-profile:v",
    "high",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(FPS),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart",
    "-t",
    s3(total),
    out,
  );
  return args;
}

/** The ffmpeg binary (ffmpeg-static), made executable in /tmp if the deployment lost its file mode. */
async function ffmpegPath(): Promise<string> {
  const bin = process.env.FFMPEG_PATH || ffmpegStatic || "";
  if (!bin) throw new Error("ffmpeg is not available on this platform");
  const mode = (await stat(/*turbopackIgnore: true*/ bin)).mode;
  if (mode & 0o111) return bin;
  const copy = path.join("/tmp", "ffmpeg");
  await copyFile(bin, copy).catch(() => undefined);
  await chmod(copy, 0o755);
  return copy;
}

/** Runs ffmpeg; rejects with the end of its error output, or after `timeoutMs`. */
export async function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  const bin = await ffmpegPath();
  await new Promise<void>((resolve, reject) => {
    const p = spawn(/*turbopackIgnore: true*/ bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d: Buffer) => {
      err = (err + d.toString()).slice(-2000);
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(signal ? `ffmpeg stopped (${signal})` : `ffmpeg failed (${code}): ${err.trim().slice(-500)}`));
    });
  });
}
