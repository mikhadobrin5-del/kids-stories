import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { kv } from "@/lib/kv";
import { noteServerJob, previewDeleted } from "@/lib/privacy";
import { eraseStored, isRef, storePreviewFile, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { FADE_MS, type Plan, type Segment, ffmpegArgs, runFfmpeg } from "@/lib/trailer-render";

// Task 13: the free trailer as a video file made in the background. The page sends the trailer's layers and
// soundtrack once; from then on the server makes the MP4 whether or not the page stays open, and the family's
// private link (/trailer?t=…) shows it on any device. The link stops working when the preview is deleted.
//
//   POST /api/trailer ─▶ queued ─▶ rendering ─▶ done
//                          ▲            │ (error, or the function was stopped: picked up again by the next look)
//                          └────────────┘ up to MAX_TRIES, then failed

export const MAX_TRIES = 3;
/** A render that has not finished in this time was stopped (the function's limit is 300 s): it is run again. */
export const STALE_MS = 6 * 60_000;
const RENDER_TIMEOUT_MS = 230_000;
/** Videos per preview: each one is a few seconds of our server's time. */
export const PER_PREVIEW = 5;
const TTL = 31 * 24 * 3600; // as long as a preview's files
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const JOB = (token: string) => `trailer:${token}`;

export type TrailerStatus = "queued" | "rendering" | "done" | "failed" | "deleted";
export type TrailerJob = {
  v: 1;
  draft: string;
  story: string;
  plan: Plan;
  /** Ids of the files we stored for it (layers, soundtrack, result): erased with the preview by their ids. */
  files: string[];
  status: TrailerStatus;
  attempts: number;
  /** When the current render was claimed. */
  at: number;
  result: string;
  error: string;
  createdAt: string;
};

// ——— What the page sends ———

const ms = (min: number, max: number) => z.number().int().min(min).max(max);
const picture = z.string().refine((r) => isRef(r) && !r.startsWith("b2:photos/"), "not a preview picture");
const SegmentIn = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("card"), file: z.string().regex(/^(intro|outro)$/), ms: ms(1000, 8000) }),
  z.object({ kind: z.literal("still"), ref: picture, overlay: z.string().regex(/^o\d{1,2}$/), ms: ms(1000, 15000), zoomIn: z.boolean() }),
  z.object({ kind: z.literal("clip"), ref: picture, overlay: z.string().regex(/^o\d{1,2}$/), ms: ms(1000, 15000) }),
]);
export const PlanIn = z
  .object({ story: z.string().max(60), segments: z.array(SegmentIn).min(3).max(14) })
  .refine((p) => p.segments[0].kind === "card" && p.segments.at(-1)!.kind === "card", "starts and ends with a card")
  .refine((p) => p.segments.slice(1, -1).every((s) => s.kind !== "card"), "scenes in between")
  .refine((p) => p.segments.filter((s) => s.kind === "clip").length <= 2, "at most two clips")
  .refine((p) => p.segments.reduce((a, s) => a + s.ms, 0) <= 100_000, "at most 100 seconds")
  .refine((p) => !!getStory(p.story), "unknown story");
export type PlanInput = z.infer<typeof PlanIn>;

/** What a sent file must be, by its first bytes. */
const KINDS = {
  jpg: (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  png: (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  wav: (b: Uint8Array) => String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WAVE",
};
export const MAX_IMAGE_BYTES = 900_000;
export const MAX_AUDIO_BYTES = 3_200_000;

/** The file a layer name stands for, checked: a JPEG or PNG layer, or the WAV soundtrack. Null if it isn't one. */
export function sniff(name: string, bytes: Uint8Array): "jpg" | "png" | "wav" | null {
  if (name === "audio") return bytes.length <= MAX_AUDIO_BYTES && KINDS.wav(bytes) ? "wav" : null;
  if (bytes.length > MAX_IMAGE_BYTES) return null;
  return KINDS.jpg(bytes) ? "jpg" : KINDS.png(bytes) ? "png" : null;
}

/** The names of the files a plan needs from the page. */
export function namesIn(p: PlanInput): string[] {
  return [...new Set(p.segments.flatMap((s) => (s.kind === "card" ? [s.file] : [s.overlay])).concat("audio"))];
}

// ——— Jobs ———

async function readJob(token: string): Promise<{ raw: string; job: TrailerJob } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const raw = await kv().get(JOB(token));
  return raw ? { raw, job: JSON.parse(raw) as TrailerJob } : null;
}

/** Changes a job atomically (compare-and-set); `change` returns null to leave it. Returns the stored job. */
async function editJob(token: string, change: (j: TrailerJob) => TrailerJob | null): Promise<{ job: TrailerJob; changed: boolean } | null> {
  for (let i = 0; i < 10; i++) {
    const cur = await readJob(token);
    if (!cur) return null;
    const next = change(structuredClone(cur.job));
    if (!next) return { job: cur.job, changed: false };
    if (await kv().cas(JOB(token), cur.raw, JSON.stringify(next))) return { job: next, changed: true };
    await new Promise((r) => setTimeout(r, Math.random() * 50));
  }
  throw new Error(`trailer ${token}: too many concurrent updates`);
}

/**
 * Stores the page's layers and soundtrack under the preview and queues the video. Returns its private token,
 * "limit" when the preview already has PER_PREVIEW videos, or "deleted" when the family deleted the preview
 * meanwhile. The caller has checked the draft and the plan.
 */
export async function createTrailer(
  draft: string,
  p: PlanInput,
  files: Map<string, { ext: "jpg" | "png" | "wav"; bytes: Uint8Array }>,
): Promise<string | "limit" | "deleted"> {
  const n = await kv().incrBy(`trailers:${draft.toLowerCase()}:n`, 1, TTL);
  if (n > PER_PREVIEW) return "limit";
  const stored = new Map<string, string>();
  const ids: string[] = [];
  for (const [name, f] of files) {
    const id = randomUUID();
    // Noted under the preview before it is stored: deleting the preview deletes it by its id.
    await noteServerJob(draft, id);
    ids.push(id);
    stored.set(name, await storePreviewFile(id, f.ext, f.bytes));
  }
  // Checked after storing: a deletion either found the ids noted above, or this sees it and removes the files.
  if (await previewDeleted(draft)) {
    await eraseStored([], undefined, ids).catch((e) => console.error("trailer: files of a deleted preview not removed", e));
    return "deleted";
  }
  const at = (name: string) => stored.get(name)!;
  const segments: Segment[] = p.segments.map((s) =>
    s.kind === "card"
      ? { kind: "card", image: at(s.file), ms: s.ms }
      : s.kind === "still"
        ? { kind: "still", image: s.ref, overlay: at(s.overlay), ms: s.ms, zoomIn: s.zoomIn }
        : { kind: "clip", video: s.ref, overlay: at(s.overlay), ms: s.ms },
  );
  const token = randomBytes(24).toString("base64url");
  const job: TrailerJob = {
    v: 1,
    draft,
    story: p.story,
    plan: { segments, audio: at("audio") },
    files: ids,
    status: "queued",
    attempts: 0,
    at: 0,
    result: "",
    error: "",
    createdAt: new Date().toISOString(),
  };
  await kv().set(JOB(token), JSON.stringify(job), { ttlSeconds: TTL });
  return token;
}

/** Whether a look at this job should (re)start its render: queued, or a render that was stopped. */
export const due = (j: TrailerJob, now = Date.now()) =>
  j.attempts < MAX_TRIES && (j.status === "queued" || (j.status === "rendering" && now - j.at > STALE_MS));

/** Downloads the plan's inputs into `dir`; returns the local path of each. */
async function fetchInputs(plan: Plan, dir: string): Promise<Map<string, string>> {
  const refs = [...new Set([plan.audio, ...plan.segments.flatMap((s) => (s.kind === "card" ? [s.image] : s.kind === "still" ? [s.image, s.overlay] : [s.video, s.overlay]))])];
  const local = new Map<string, string>();
  await Promise.all(
    refs.map(async (ref, i) => {
      const r = await fetch(await toUrl(ref, 900), { signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`input ${i} unavailable (${r.status})`);
      const file = path.join(dir, `in-${i}`);
      await writeFile(file, new Uint8Array(await r.arrayBuffer()));
      local.set(ref, file);
    }),
  );
  return local;
}

/**
 * Makes the video if it is due (claimed atomically, so two looks never render it twice). Safe to call any number of
 * times from anywhere. Returns the job as it ends up.
 */
export async function renderTrailer(token: string, now = Date.now()): Promise<TrailerJob | null> {
  const claimed = await editJob(token, (j) => (due(j, now) ? { ...j, status: "rendering", attempts: j.attempts + 1, at: now, error: "" } : null));
  if (!claimed?.changed) return claimed?.job ?? null;
  const job = claimed.job;
  const gone = async () => (await editJob(token, (j) => ({ ...j, status: "deleted", result: "" })))?.job ?? null;
  if (await previewDeleted(job.draft)) return gone();
  const dir = await mkdtemp(path.join(tmpdir(), "trailer-"));
  try {
    const local = await fetchInputs(job.plan, dir);
    const out = path.join(dir, "trailer.mp4");
    await runFfmpeg(ffmpegArgs(job.plan, (ref) => local.get(ref)!, out), RENDER_TIMEOUT_MS);
    const id = randomUUID();
    await noteServerJob(job.draft, id); // before it is stored: a deletion either finds it, or this sees the deletion
    const ref = await storePreviewFile(id, "mp4", new Uint8Array(await readFile(out)));
    if (await previewDeleted(job.draft)) {
      await eraseStored([ref], undefined, [id]).catch((e) => console.error(`trailer ${token}: late file not deleted`, e));
      return gone();
    }
    const done = await editJob(token, (j) => (j.status === "rendering" && j.at === now ? { ...j, status: "done", result: ref, files: [...j.files, id] } : null));
    return done?.job ?? null;
  } catch (e) {
    console.error(`trailer ${token}: render failed`, e);
    const message = (e as Error).message.slice(0, 300);
    const r = await editJob(token, (j) =>
      j.status === "rendering" && j.at === now ? { ...j, status: j.attempts < MAX_TRIES ? "queued" : "failed", error: message } : null,
    );
    return r?.job ?? null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The job behind a private link, or null when it is unknown or its preview was deleted. */
export async function trailerFor(token: string): Promise<TrailerJob | null> {
  const found = await readJob(token);
  if (!found || found.job.status === "deleted") return null;
  if (await previewDeleted(found.job.draft)) return null;
  return found.job;
}

/** How long the video is, for the page. */
export const seconds = (plan: { segments: { ms: number }[] }) => Math.round(plan.segments.reduce((a, s) => a + s.ms, 0) / 1000);
export { FADE_MS };
