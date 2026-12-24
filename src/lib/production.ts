import "server-only";
import { randomUUID } from "node:crypto";
import { clipPrompt, outroClipPrompt, parseLook, scenePrompt } from "@/lib/ai";
import { type FixReason, trackFix, trackSpend } from "@/lib/analytics";
import { COST_CENTS } from "@/lib/budget";
import { kv } from "@/lib/kv";
import { type Fix, type Order, type OrderStatus, getOrder, requeueErase, updateOrder } from "@/lib/orders";
import { type Lang, getStory, personalize } from "@/lib/stories";
import { cleanSaying, spoken } from "@/lib/voice-check";
import { VOICES } from "@/lib/voices";

// Production of a paid order's full movie (audit task 05), as a queue of jobs per order, shot and version.
//
//   paid ──start──▶ queued ──▶ rendering ──▶ review ──approve──▶ ready ──(delivery, task 07)──▶ delivered
//                                  ▲            │
//                                  └── redo a shot or a line (new version, no new purchase)
//
// Every shot is a 10-second clip animated from the scene the family approved, plus one narrated line.
// A scene whose preview picture failed is painted first (a "still" job), as the preview page promised.
// Task 12: the narrator says the name the way the family spelled it before paying, and the movie ends with an outro
// shot (the last scene settling, 5 or 10 seconds) over the dedication the family heard: that very recording when
// the movie's voice and language are the ones it was made with, otherwise the same words read again.
// When all are done, the master is composed (clips back to back, the lines over them, the story's music
// under everything) and checked (container, codecs, length) before the team watches it.
//
// advance() is the worker. It is idempotent and safe to run from anywhere, any number of times: the studio
// page, a provider webhook (only a nudge: results are always read from the provider), or the daily cron.
// Each step is claimed with a compare-and-set before it is submitted, so two workers never submit it twice.
// A failed step is retried twice with a growing delay, then waits for a person ("manual").
// Every submission is recorded as a run with its estimated cost; past the per-order cap nothing more is
// submitted without a person.

export type JobKind = "still" | "clip" | "line" | "master";
export type StepStatus = "todo" | "running" | "retry" | "done" | "manual";

export type Step = {
  status: StepStatus;
  /** Bumped by a redo; a result from an older version is ignored. */
  version: number;
  /** Submissions for this version. */
  attempts: number;
  requestId: string;
  /**
   * A new random id for every claim. It names the claim's request id written aside (see SUBMITTED): attempts restart
   * at 0 when a person resumes a step, so they can't tell an old claim from a new one (Codex review, stage 5).
   */
  claim?: string;
  /** "running": when it was claimed. "retry": not before this time. */
  at: number;
  ref: string;
  error: string;
};

/**
 * One scene of the movie, in the story's order (shot i is story scene i). `paint` exists only when the order had no
 * picture for the scene: the still is painted first, and the clip waits for it.
 * Task 12: `text` is the line as captions show it, `spoken` what the narrator reads when the family spelled the name
 * for the ear ("MY-uh"). The outro shot (`outro`) is last: it animates the picture of shot `from` (the story's last
 * scene) for `ms`, under the dedication.
 */
export type Shot = {
  key: string;
  still: string;
  text: string;
  spoken?: string;
  ms?: number;
  outro?: boolean;
  from?: string;
  paint?: Step | null;
  clip: Step;
  line: Step;
};

export type Run = {
  at: string;
  kind: JobKind;
  shot: string;
  version: number;
  requestId: string;
  cents: number;
  outcome: "submitted" | "done" | "failed" | "not_submitted";
  error?: string;
};

export type Qc = { ok: boolean; notes: string[] };

export type Production = {
  startedAt: string;
  lang: Lang;
  voice: string;
  shots: Shot[];
  master: Step;
  qc: Qc | null;
  /** The master the team approved for the family (a redo makes a new master, which needs its own approval). */
  approved?: { version: number; ref: string; at: string } | null;
  /** Estimated cost of every submission so far, in cents (fal's dashboard has the exact bill, tagged by order). */
  costCents: number;
  runs: Run[];
};

export const SHOT_MS = 10_000;
/** The outro is 5 seconds, or 10 when the dedication is too long to be read in 4.5 (about 13 characters a second). */
export const OUTRO_SHORT_MS = 5_000;
export const OUTRO_SHORT_CHARS = 55;
export const OUTRO_KEY = "outro";
export const outroMs = (said: string) => (said.length <= OUTRO_SHORT_CHARS ? OUTRO_SHORT_MS : SHOT_MS);
export const shotMs = (s: Pick<Shot, "ms">) => s.ms ?? SHOT_MS;
export const VOICE_IN_MS = 500;
export const MAX_TRIES = 3; // the first try and two retries
export const RETRY_DELAY_MS = [60_000, 5 * 60_000];
/** A claimed step whose submission never got recorded (the worker died) is retried after this. */
export const CLAIM_TIMEOUT_MS = 2 * 60_000;
export const COST: Record<JobKind, number> = { still: COST_CENTS.image, clip: COST_CENTS.clip10, line: COST_CENTS.voiceLine, master: 5 };
/** What one submission costs: a 5-second clip (the short outro) costs half a 10-second one. */
export const costOf = (kind: JobKind, shot?: Pick<Shot, "ms"> | null) =>
  kind === "clip" && shot && shotMs(shot) <= OUTRO_SHORT_MS ? COST_CENTS.clip5 : COST[kind];
/**
 * A submission's request id, written aside right after the provider took the job, with a plain write that no other
 * worker can conflict with. Recording it on the order can lose to too many concurrent updates (or the function can
 * be stopped in between): the next pass adopts the job from here instead of paying for it again (audit Q08).
 */
const SUBMITTED = (orderId: string, claim: string) => `prod-req:${orderId}:${claim}`;
const SUBMITTED_TTL = 30 * 24 * 3600;
export const capCents = () => Math.round(Number(process.env.PRODUCTION_CAP_USD || 8) * 100);

/** What the worker needs from the outside world. The real one talks to fal and storage; tests pass a fake. */
export interface Provider {
  submit(kind: JobKind, input: Record<string, unknown>, tags: Record<string, string>): Promise<string>;
  check(kind: JobKind, requestId: string): Promise<{ state: "pending" } | { state: "done"; url: string } | { state: "failed"; error: string; transient: boolean }>;
  /** Copies a finished result to where the order keeps its files; returns its reference. */
  keep(orderId: string, name: string, url: string, ext: "jpg" | "mp4" | "mp3"): Promise<string>;
  /** Deletes a kept file for good (every stored version): used when the order was erased while it was being kept. */
  discard(ref: string): Promise<void>;
  /** A URL the provider can fetch, for a reference. */
  url(ref: string): Promise<string>;
  /** The soundtrack cut to the movie's length (the composer plays whatever it gets to the end). */
  music(url: string, ms: number): Promise<string>;
  inspect(url: string): Promise<MediaInfo>;
}

export type MediaInfo = {
  container: string;
  codec: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  audioCodec: string | null;
};

const step = (version = 1): Step => ({ status: "todo", version, attempts: 0, requestId: "", at: 0, ref: "", error: "" });

/** What the narrator reads, when it differs from the caption: the name in the family's spelling for the ear. */
const said = (text: string, name: string, saying: string): Pick<Shot, "spoken"> => {
  const s = spoken(text, name, saying);
  return s !== text ? { spoken: s } : {};
};

export const ACTIVE: ReadonlySet<OrderStatus> = new Set(["queued", "rendering"]);

/** Starts production of a paid order: one shot per scene of the story, painting the ones the preview missed. */
export async function startProduction(orderId: string, opts: { lang?: Lang; voice?: string } = {}): Promise<{ ok: boolean; error?: string }> {
  const order = await getOrder(orderId);
  if (!order) return { ok: false, error: "no such order" };
  if (order.erasedAt) return { ok: false, error: "this order's data was erased" };
  const story = getStory(order.story);
  if (!story) return { ok: false, error: "unknown story" };
  // The movie comes with the story's music (checkout and the receipt promise it). It is composed once per story in
  // the studio and pinned in stories.ts; without it the master would be narration only.
  if (!story.music?.url) {
    return { ok: false, error: `"${story.title}" has no soundtrack yet: compose it in the studio (Music) and pin it in stories.ts, then start again` };
  }
  const lang: Lang = opts.lang === "ru" ? "ru" : "en";
  const voice = VOICES.find((v) => v === opts.voice) ?? VOICES[0];
  // Scenes are positional: picture i belongs to story scene i ("" = not painted yet). A list of another length
  // can't be matched to the story safely, so it is refused rather than guessed.
  if (order.sceneRefs.length !== story.scenes.length) {
    return { ok: false, error: `the order has ${order.sceneRefs.length} scene pictures, the story has ${story.scenes.length}` };
  }
  if (!order.avatarRef) return { ok: false, error: "the order has no portrait" };
  const nc = order.nameCheck ?? null;
  const saying = nc?.saying ?? "";
  const shots: Shot[] = story.scenes.map((sc, i) => {
    const still = order.sceneRefs[i] ?? "";
    const text = personalize(lang === "ru" ? (sc.ru ?? sc.caption) : sc.caption, order.childName);
    return { key: sc.key, still, text, ...said(text, order.childName, saying), paint: still ? null : step(), clip: step(), line: step() };
  });
  // The dedication the family heard and confirmed before paying (orders made before task 12 have none).
  if (nc?.dedication) {
    const last = shots[shots.length - 1];
    const sameRecording = !!nc.recordingRef && nc.voice === voice && nc.lang === lang;
    const outro: Shot = {
      key: OUTRO_KEY,
      outro: true,
      from: last.key,
      still: last.still, // "" while the last scene is being painted: set when it is
      text: nc.dedication,
      ...said(nc.dedication, order.childName, saying),
      ms: outroMs(spoken(nc.dedication, order.childName, saying)),
      paint: null,
      clip: step(),
      line: sameRecording ? { ...step(), status: "done", ref: nc.recordingRef } : step(),
    };
    shots.push(outro);
  }
  const toPaint = shots.filter((s) => s.paint).length;
  const at = new Date().toISOString();
  const r = await updateOrder(orderId, (o) =>
    // Checked again here: an erase between the read above and this write must not get the shots (scene pictures,
    // lines with the child's name) written back into the scrubbed order.
    o.status !== "paid" || o.erasedAt
      ? null
      : {
          ...o,
          status: "queued",
          production: { startedAt: at, lang, voice, shots, master: step(), qc: null, costCents: 0, runs: [] },
          history: [
            ...o.history,
            {
              at,
              status: "queued",
              note:
                `production started (${shots.length} shots${toPaint ? `, ${toPaint} to paint` : ""}, ${lang}, ${voice})` +
                (shots.some((x) => x.outro) ? `; ends with the dedication${shots.at(-1)?.line.status === "done" ? " the family heard" : ", read again in this voice"}` : ""),
            },
          ],
        },
  );
  if (r?.order.erasedAt) return { ok: false, error: "this order's data was erased" };
  return r?.changed ? { ok: true } : { ok: false, error: `order is ${r?.order.status ?? "missing"}, not paid` };
}

const FIXABLE: ReadonlySet<OrderStatus> = new Set(["queued", "rendering", "review", "ready", "delivered"]);

/**
 * The order's fixes with this one noted (task 12): the open fix with the same reason (not delivered yet) takes it,
 * otherwise a new fix starts. Returns the fix that was started, if any.
 */
function noteFix(o: Order, reason: FixReason, what: string, at: string): { fixes: Fix[]; started: Fix | null } {
  const fixes = [...(o.fixes ?? [])];
  const open = fixes.findIndex((f) => f.reason === reason && !f.deliveredAt);
  if (open >= 0) {
    fixes[open] = { ...fixes[open], what: [...new Set([...fixes[open].what, what])] };
    return { fixes, started: null };
  }
  const started: Fix = { id: `fix_${randomUUID()}`, reason, at, what: [what], afterDelivery: !!o.deliveredAt, deliveredAt: null };
  return { fixes: [...fixes, started], started };
}

/**
 * Redo one shot's clip or narrated line as a new version. The master is recomposed afterwards. No new purchase.
 * With a reason (the desk always gives one) the redo is counted as a fix (task 12).
 */
export async function redo(orderId: string, shotKey: string, what: "clip" | "line", note = "", reason?: FixReason): Promise<boolean> {
  const at = new Date().toISOString();
  let started: Fix | null = null;
  const r = await updateOrder(orderId, (o) => {
    started = null;
    const p = o.production;
    const shot = p?.shots.find((s) => s.key === shotKey);
    // "delivered" too: a fix after delivery (task 07). The family keeps seeing the approved version meanwhile.
    if (!p || !shot || o.erasedAt || !FIXABLE.has(o.status)) return null;
    shot[what] = step(shot[what].version + 1);
    p.master = step(p.master.version + 1);
    p.qc = null;
    const fix = reason ? noteFix(o, reason, `${what} ${shotKey}`, at) : null;
    started = fix?.started ?? null;
    return {
      ...o,
      status: o.status === "queued" ? "queued" : "rendering",
      ...(fix ? { fixes: fix.fixes } : {}),
      history: [
        ...o.history,
        { at, status: o.status === "queued" ? "queued" : "rendering", note: `redo ${what} ${shotKey}${reason ? ` (${reason})` : ""}${note ? `: ${note}` : ""}` },
      ],
    };
  });
  const fix = started as Fix | null;
  if (r?.changed && fix) await trackFix(fix.id, reason!, Date.parse(fix.at), r.order.stripe.livemode ? "live" : "test");
  return r?.changed ?? false;
}

/**
 * The family says the name is said wrong (task 12): the team types a new spelling for the ear ("MY-uh"). Every line
 * that says the name is read again with it (the outro too, so the family's earlier recording is replaced), and the
 * master is recomposed. Counted as a fix with reason "name". Captions keep the name as the family typed it.
 */
export async function changeSaying(orderId: string, raw: string): Promise<{ ok: boolean; error?: string; lines?: number }> {
  const saying = cleanSaying(raw);
  if (saying === null) return { ok: false, error: "Spell the name with letters only (for example MY-uh)." };
  const at = new Date().toISOString();
  let started: Fix | null = null;
  let lines = 0;
  const r = await updateOrder(orderId, (o) => {
    started = null;
    lines = 0;
    const p = o.production;
    if (!p || o.erasedAt || !FIXABLE.has(o.status) || (o.nameCheck?.saying ?? "") === saying) return null;
    for (const shot of p.shots) {
      const next = said(shot.text, o.childName, saying).spoken;
      if (next === shot.spoken) continue;
      if (next) shot.spoken = next;
      else delete shot.spoken;
      if (shot.outro) {
        // A longer reading may need the 10-second outro: its clip is made again at the new length.
        const ms = outroMs(next ?? shot.text);
        if (ms !== shotMs(shot)) {
          shot.ms = ms;
          shot.clip = step(shot.clip.version + 1);
        }
      }
      shot.line = step(shot.line.version + 1);
      lines++;
    }
    p.master = step(p.master.version + 1);
    p.qc = null;
    const fix = noteFix(o, "name", "spelling", at);
    started = fix.started;
    const status: OrderStatus = o.status === "queued" ? "queued" : "rendering";
    const base = o.nameCheck ?? { saying: "", dedication: "", recordingRef: "", voice: "", lang: "", heardAt: "", confirmedAt: "" };
    return {
      ...o,
      status,
      nameCheck: { ...base, saying, changedByTeam: (base.changedByTeam ?? 0) + 1 },
      fixes: fix.fixes,
      // No spelling in the history: an erase scrubs the order's names, not its history.
      history: [...o.history, { at, status, note: `the team changed how the name is said (${lines} line${lines === 1 ? "" : "s"} read again)` }],
    };
  });
  if (!r) return { ok: false, error: "No such order." };
  if (!r.changed) return { ok: false, error: (r.order.nameCheck?.saying ?? "") === saying ? "The name is already said like that." : `The order is "${r.order.status}".` };
  const fix = started as Fix | null;
  if (fix) await trackFix(fix.id, "name", Date.parse(fix.at), r.order.stripe.livemode ? "live" : "test");
  return { ok: true, lines };
}

/** Lets a step that waits for a person ("manual") run again, e.g. after the team raised the cost cap. */
export async function resume(orderId: string): Promise<boolean> {
  const r = await updateOrder(orderId, (o) => {
    const p = o.production;
    if (!p) return null;
    let changed = false;
    for (const s of allSteps(p)) {
      if (s.step.status === "manual") {
        Object.assign(s.step, { status: "todo", attempts: 0, error: "" });
        changed = true;
      }
    }
    return changed ? { ...o, status: o.status === "review" ? "rendering" : o.status } : null;
  });
  return r?.changed ?? false;
}

/** The team watched the master and approves it for delivery. */
export async function approve(orderId: string): Promise<boolean> {
  const at = new Date().toISOString();
  const r = await updateOrder(orderId, (o) =>
    o.status === "review" && o.production?.master.status === "done" && o.production.master.ref
      ? {
          ...o,
          status: "ready",
          production: { ...o.production, approved: { version: o.production.master.version, ref: o.production.master.ref, at } },
          history: [...o.history, { at, status: "ready", note: `master v${o.production.master.version} approved` }],
        }
      : null,
  );
  return r?.changed ?? false;
}

type Ref = { kind: JobKind; shot: string; step: Step };

function allSteps(p: Production): Ref[] {
  return [
    ...p.shots.flatMap((s) => [
      ...(s.paint ? [{ kind: "still" as const, shot: s.key, step: s.paint }] : []),
      { kind: "clip" as const, shot: s.key, step: s.clip },
      { kind: "line" as const, shot: s.key, step: s.line },
    ]),
    { kind: "master", shot: "", step: p.master },
  ];
}

function find(p: Production | null | undefined, kind: JobKind, shot: string): Step | null {
  if (!p) return null;
  if (kind === "master") return p.master;
  const s = p.shots.find((x) => x.key === shot);
  if (!s) return null;
  return kind === "still" ? (s.paint ?? null) : s[kind];
}

/** Where each shot starts, for shots of these lengths (10 s each when not given). */
const starts = (count: number, ms?: number[]) => {
  const out: number[] = [];
  let t = 0;
  for (let i = 0; i < count; i++) {
    out.push(t);
    t += ms?.[i] ?? SHOT_MS;
  }
  return { at: out, total: t };
};

/**
 * The compose request: clips back to back, each narrated line half a second into its shot, music under all.
 * `ms` gives each shot's length (the outro is shorter); 10 seconds each when not given. The composer ignores an
 * audio track's `duration`, so `music` must already be cut to the film's length (src/lib/music-fit.ts).
 */
export function composeTracks(clips: string[], lines: string[], music: string | null, ms?: number[]) {
  const { at, total } = starts(clips.length, ms);
  const len = (i: number) => ms?.[i] ?? SHOT_MS;
  const tracks: { id: string; type: "video" | "audio"; keyframes: { url: string; timestamp: number; duration: number }[] }[] = [
    { id: "picture", type: "video", keyframes: clips.map((url, i) => ({ url, timestamp: at[i], duration: len(i) })) },
    { id: "narration", type: "audio", keyframes: lines.map((url, i) => ({ url, timestamp: at[i] + VOICE_IN_MS, duration: len(i) - VOICE_IN_MS })) },
  ];
  if (music) tracks.push({ id: "music", type: "audio", keyframes: [{ url: music, timestamp: 0, duration: total }] });
  return { tracks };
}

const vttTime = (ms: number) => {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;
};

/**
 * WebVTT captions for a composed film: each narrated line on screen while it is spoken (the timing of composeTracks).
 * Used for the site's sample movie; the delivered film's captions (audit task 13) use the same timing.
 */
export function filmCaptions(lines: string[], ms?: number[]): string {
  const cue = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\s+/g, " ").trim();
  const { at } = starts(lines.length, ms);
  return [
    "WEBVTT",
    "",
    ...lines.flatMap((text, i) => [String(i + 1), `${vttTime(at[i] + VOICE_IN_MS)} --> ${vttTime(at[i] + (ms?.[i] ?? SHOT_MS) - 250)}`, cue(text), ""]),
  ].join("\n");
}

/**
 * Automatic checks on the composed master. A person still watches it in Safari and Chrome before approval.
 * `shots`: how many 10-second shots, or each shot's length in milliseconds.
 */
export function qcVerdict(m: MediaInfo, shots: number | number[]): Qc {
  const notes: string[] = [];
  if (!/mp4|mov/i.test(m.container)) notes.push(`container is ${m.container}, expected mp4`);
  if (!/h264|avc/i.test(m.codec)) notes.push(`video codec is ${m.codec}, expected H.264 (plays everywhere)`);
  if (!m.audioCodec) notes.push("no audio track");
  else if (!/aac/i.test(m.audioCodec)) notes.push(`audio codec is ${m.audioCodec}, expected AAC`);
  const expected = (Array.isArray(shots) ? shots.reduce((a, b) => a + b, 0) : shots * SHOT_MS) / 1000;
  if (Math.abs(m.duration - expected) > 1.5) notes.push(`length is ${m.duration.toFixed(1)} s, expected about ${expected} s`);
  if (m.width < 1024) notes.push(`width is ${m.width}px, expected at least 1024px`);
  if (m.fps < 23 || m.fps > 61) notes.push(`frame rate is ${m.fps}`);
  return { ok: notes.length === 0, notes };
}

type Urls = { still?: string; portrait?: string; photos?: string[]; clips?: string[]; lines?: string[]; music?: string | null };

function inputFor(order: Order, p: Production, kind: JobKind, shot: Shot | null, urls: Urls) {
  const story = getStory(order.story);
  if (kind === "still" && shot && story) {
    // The same request the preview makes for a scene (portrait + photos, the story's outfit, the child's age).
    const scene = story.scenes.find((s) => s.key === shot.key);
    const photos = urls.photos ?? [];
    return {
      prompt: scenePrompt(scene?.prompt ?? "", story.outfit, parseLook(order.look), photos.length, order.age),
      image_urls: [urls.portrait, ...photos],
      aspect_ratio: "21:9",
      num_images: 1,
      output_format: "jpeg",
    };
  }
  if (kind === "clip" && shot) {
    const scene = story?.scenes.find((s) => s.key === (shot.from ?? shot.key));
    const look = parseLook(order.look);
    const prompt = shot.outro ? outroClipPrompt(scene?.prompt ?? "", look, order.age) : clipPrompt(scene?.prompt ?? "", look, order.age);
    return { prompt, image_url: urls.still, duration: String(shotMs(shot) / 1000) };
  }
  if (kind === "line" && shot) {
    const i = p.shots.indexOf(shot);
    const read = (s?: Shot) => (s ? (s.spoken ?? s.text) : undefined);
    return {
      text: read(shot),
      voice: p.voice,
      stability: 0.45,
      similarity_boost: 0.75,
      style: 0.35,
      speed: 0.92,
      previous_text: read(p.shots[i - 1]),
      next_text: read(p.shots[i + 1]),
    };
  }
  return composeTracks(urls.clips ?? [], urls.lines ?? [], urls.music ?? null, p.shots.map(shotMs));
}

/** Saves a change to one step, only if it is still the same version (a redo or another worker may have moved on). */
async function save(orderId: string, kind: JobKind, shot: string, version: number, change: (s: Step, p: Production, o: Order) => boolean) {
  return updateOrder(orderId, (o) => {
    const p = o.production;
    const s = find(p, kind, shot);
    if (!p || !s || s.version !== version) return null;
    return change(s, p, o) ? o : null;
  });
}

function failure(s: Step, now: number, error: string, transient: boolean) {
  const again = transient && s.attempts < MAX_TRIES;
  Object.assign(s, {
    status: again ? "retry" : "manual",
    at: again ? now + RETRY_DELAY_MS[Math.min(s.attempts - 1, RETRY_DELAY_MS.length - 1)] : 0,
    requestId: "",
    error,
  });
}

/**
 * A file stored for an order that was erased while it was being stored must not outlive the erase: delete it, or
 * hand it to the erase's retry (desk "Finish erasing", daily cron) if that fails. True if the order was erased.
 */
async function dropIfErased(provider: Provider, orderId: string, ref: string, known?: Order | null): Promise<boolean> {
  if (!(known ?? (await getOrder(orderId)))?.erasedAt) return false;
  await provider.discard(ref).catch(async (e) => {
    console.error(`order ${orderId}: discarding ${ref} failed, queued for the erase retry`, e);
    await requeueErase(orderId, [ref]).catch((e2) => console.error(`order ${orderId}: requeue failed`, e2));
  });
  return true;
}

/** Moves one order's production forward as far as it can right now. Returns what it did, for logs and tests. */
export async function advance(orderId: string, provider: Provider, now = Date.now()): Promise<string[]> {
  const did: string[] = [];
  const order = await getOrder(orderId);
  const p = order?.production;
  if (!order || !p || !ACTIVE.has(order.status) || order.erasedAt) return did;

  // 1. Collect finished work.
  for (const { kind, shot, step: s } of allSteps(p)) {
    if (s.status !== "running") continue;
    if (!s.requestId) {
      // Claimed, but the submission isn't on the order yet: still being submitted, or its record was lost.
      let known: string | null = null;
      try {
        if (s.claim) known = await kv().get(SUBMITTED(order.id, s.claim));
      } catch (e) {
        did.push(`${kind} ${shot}: lookup failed (${(e as Error).message})`);
        continue;
      }
      if (known) {
        // The provider took it: adopt it (its cost was counted when it was claimed).
        if (await record(order.id, kind, shot, s.version, s.claim!, known, now)) did.push(`${kind} ${shot}: submission recorded`);
        continue;
      }
      // Never submitted: the worker died in between. Try again later.
      if (now - s.at > CLAIM_TIMEOUT_MS) {
        const claim = s.claim;
        await save(order.id, kind, shot, s.version, (x) => {
          if (x.status !== "running" || x.requestId || x.claim !== claim) return false;
          failure(x, now, "submission was not recorded", true);
          return true;
        });
        did.push(`${kind} ${shot}: lost claim`);
      }
      continue;
    }
    let result: Awaited<ReturnType<Provider["check"]>>;
    try {
      result = await provider.check(kind, s.requestId);
    } catch (e) {
      did.push(`${kind} ${shot}: check failed (${(e as Error).message})`);
      continue; // the provider is unreachable: look again next time
    }
    if (result.state === "pending") continue;
    if (result.state === "done") {
      let ref: string;
      let qc: Qc | null = null;
      try {
        const ext = kind === "line" ? "mp3" : kind === "still" ? "jpg" : "mp4";
        ref = await provider.keep(order.id, kind === "master" ? `master-v${s.version}` : `${kind}-${shot}-v${s.version}`, result.url, ext);
      } catch (e) {
        did.push(`${kind} ${shot}: keep failed (${(e as Error).message})`);
        continue; // the result stays at the provider: collect it next time
      }
      if (kind === "master") {
        try {
          qc = qcVerdict(await provider.inspect(result.url), p.shots.map(shotMs));
        } catch (e) {
          // Collected again next time. The copy just stored isn't saved anywhere: if the order was erased while it
          // was being stored, it must go now (the erase may already have swept the folder).
          if (await dropIfErased(provider, order.id, ref)) did.push(`${kind} ${shot}: discarded (order erased)`);
          else did.push(`${kind} ${shot}: inspection failed (${(e as Error).message})`);
          continue;
        }
      }
      const requestId = s.requestId;
      const saved = await save(order.id, kind, shot, s.version, (x, pp, o) => {
        if (o.erasedAt || x.status !== "running" || x.requestId !== requestId) return false;
        Object.assign(x, { status: "done", ref, error: "" });
        pp.runs.push({ at: new Date(now).toISOString(), kind, shot, version: x.version, requestId, cents: 0, outcome: "done" });
        if (kind === "still") {
          // The painted scene becomes the shot's picture and the order's scene picture (same position), and the
          // outro's when it animates this scene (task 12).
          const i = pp.shots.findIndex((z) => z.key === shot);
          pp.shots[i].still = ref;
          o.sceneRefs[i] = ref;
          for (const z of pp.shots) if (z.from === shot && !z.still) z.still = ref;
        }
        if (kind === "master") {
          pp.qc = qc;
          // Refunded (or cancelled) while this was being stored: keep the file on record so an erase finds it,
          // but never put the movie up for approval and delivery again (Codex review, stage 4).
          if (ACTIVE.has(o.status)) {
            o.status = "review";
            o.history.push({ at: new Date(now).toISOString(), status: "review", note: qc?.ok ? "master ready for review" : `master ready, QC: ${qc?.notes.join("; ")}` });
          } else {
            o.history.push({ at: new Date(now).toISOString(), status: o.status, note: `master v${x.version} collected after the order became ${o.status}: not sent for review` });
          }
        }
        return true;
      });
      if (!saved?.changed && (await dropIfErased(provider, order.id, ref, saved?.order))) {
        did.push(`${kind} ${shot}: discarded (order erased)`);
        continue;
      }
      did.push(`${kind} ${shot}: done`);
    } else {
      const requestId = s.requestId;
      await save(order.id, kind, shot, s.version, (x, pp) => {
        if (x.status !== "running" || x.requestId !== requestId) return false;
        failure(x, now, result.error, result.transient);
        pp.runs.push({ at: new Date(now).toISOString(), kind, shot, version: x.version, requestId, cents: 0, outcome: "failed", error: result.error });
        return true;
      });
      did.push(`${kind} ${shot}: failed (${result.error})`);
    }
  }

  // 2. Submit what is due: every clip and line, then the master once all of them are done.
  const fresh = await getOrder(orderId);
  const fp = fresh?.production;
  if (!fresh || !fp || !ACTIVE.has(fresh.status) || fresh.erasedAt) return did;
  const shotsDone = fp.shots.every((s) => s.clip.status === "done" && s.line.status === "done");
  const story = getStory(fresh.story);
  for (const { kind, shot, step: s } of allSteps(fp)) {
    const due = s.status === "todo" || (s.status === "retry" && s.at <= now);
    if (!due || (kind === "master" && !shotsDone)) continue;
    const sh = fp.shots.find((x) => x.key === shot) ?? null;
    if (kind === "clip" && !sh?.still) continue; // its scene is still being painted
    let input: Record<string, unknown>;
    try {
      input = inputFor(fresh, fp, kind, sh, {
        still: kind === "clip" && sh ? await provider.url(sh.still) : undefined,
        portrait: kind === "still" ? await provider.url(fresh.avatarRef) : undefined,
        photos: kind === "still" ? await Promise.all(fresh.photoRefs.map((r) => provider.url(r))) : undefined,
        clips: kind === "master" ? await Promise.all(fp.shots.map((x) => provider.url(x.clip.ref))) : undefined,
        lines: kind === "master" ? await Promise.all(fp.shots.map((x) => provider.url(x.line.ref))) : undefined,
        music: kind === "master" ? (story?.music?.url ? await provider.music(story.music.url, fp.shots.reduce((a, x) => a + shotMs(x), 0)) : null) : undefined,
      });
    } catch (e) {
      did.push(`${kind} ${shot}: inputs unavailable (${(e as Error).message})`);
      continue;
    }

    // Claim it (and its estimated cost) before submitting, so no other worker submits it too.
    const cents = costOf(kind, sh);
    let overCap = false;
    const claimed = await save(fresh.id, kind, shot, s.version, (x, pp, o) => {
      // Never submit for an erased order, or one refunded or cancelled since the check above.
      if (o.erasedAt || !ACTIVE.has(o.status) || !(x.status === "todo" || (x.status === "retry" && x.at <= now))) return false;
      if (pp.costCents + cents > capCents()) {
        Object.assign(x, { status: "manual", error: `cost cap of $${(capCents() / 100).toFixed(2)} reached` });
        overCap = true;
        return true;
      }
      Object.assign(x, { status: "running", requestId: "", claim: randomUUID(), at: now, attempts: x.attempts + 1, error: "" });
      pp.costCents += cents;
      if (o.status === "queued") {
        o.status = "rendering";
        o.history.push({ at: new Date(now).toISOString(), status: "rendering", note: "first job submitted" });
      }
      return true;
    });
    if (!claimed?.changed) continue;
    if (overCap) {
      did.push(`${kind} ${shot}: over the cost cap, waiting for a person`);
      continue;
    }
    await trackSpend("production", cents, { at: now, orderOf: fresh.draftId });
    const claim = find(claimed.order.production, kind, shot)?.claim ?? "";
    let requestId: string;
    try {
      requestId = await provider.submit(kind, input, { kind, order: fresh.id, env: process.env.VERCEL_ENV ?? "local" });
    } catch (e) {
      // A numeric status means the provider answered and refused: nothing runs, so nothing is charged.
      const code = (e as { status?: unknown }).status;
      const refused = typeof code === "number";
      const message = (e as Error).message || "submit failed";
      await save(fresh.id, kind, shot, s.version, (x, pp) => {
        if (x.status !== "running" || x.requestId || x.claim !== claim) return false;
        failure(x, now, message, !refused || (code as number) >= 500 || code === 429);
        if (refused) pp.costCents -= cents;
        pp.runs.push({ at: new Date(now).toISOString(), kind, shot, version: x.version, requestId: "", cents: refused ? 0 : cents, outcome: refused ? "not_submitted" : "failed", error: message });
        return true;
      });
      if (refused) await trackSpend("production", -cents, { at: now, orderOf: fresh.draftId });
      did.push(`${kind} ${shot}: submit failed (${message})`);
      continue;
    }
    // Only the provider's answer decides whether the job runs: a failure to record it below is not a failed
    // submission (that would submit it again). The id is written aside first, then put on the order.
    const aside = await kv()
      .set(SUBMITTED(fresh.id, claim), requestId, { ttlSeconds: SUBMITTED_TTL })
      .then(() => null, (e: Error) => e);
    try {
      await record(fresh.id, kind, shot, s.version, claim, requestId, now);
      did.push(`${kind} ${shot}: submitted`);
    } catch (e) {
      // Without the note aside too, the claim times out and the job is submitted again: say so loudly.
      console.error(`order ${fresh.id}: recording ${kind} ${shot} (${requestId}) failed${aside ? ", and so did the note aside" : "; the next pass adopts it"}`, e);
      did.push(`${kind} ${shot}: submitted, record pending (${(e as Error).message})`);
    }
  }
  return did;
}

/** Puts a submitted job's request id on its step, once, if the step is still that claim. */
async function record(orderId: string, kind: JobKind, shot: string, version: number, claim: string, requestId: string, now: number) {
  const r = await save(orderId, kind, shot, version, (x, pp) => {
    if (x.status !== "running" || x.requestId || x.claim !== claim) return false;
    x.requestId = requestId;
    pp.runs.push({ at: new Date(now).toISOString(), kind, shot, version: x.version, requestId, cents: costOf(kind, pp.shots.find((z) => z.key === shot)), outcome: "submitted" });
    return true;
  });
  return r?.changed ?? false;
}
