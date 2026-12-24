"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CropDialog } from "@/components/CropDialog";
import { MAX_PHOTOS, type Photo, PhotoSlots, SLOTS } from "@/components/PhotoSlots";
import { type Crop, isWhole } from "@/lib/photo-check";
import { PhotoError, forUpload, prepare, previewOf } from "@/lib/photo-prep";
import DueBy from "@/components/DueBy";
import Trailer, { type TrailerFrame } from "@/components/Trailer";
import { BRAND, MOVIE, MOVIE_POINTS, OFFERS, OFFERS_ON_SALE, type OfferKey, PACK_PRICE_TEST, onSale, perMovie, usd } from "@/lib/offers";
import { type Lang, type Story, personalize } from "@/lib/stories";
import { VOICES } from "@/lib/voices";
import { CONSENT_VERSION, consentText } from "@/lib/consent";
import { NAME_HINT, cleanName } from "@/lib/names";
import { checkoutDraftId, draftJobs, forgetPolledJobs, notePolledJob, polledJobs, previewRefs, startOverPatch } from "@/lib/draft-id";
import { type Variant, anonKeeper, forcedVariant, framesTestOn, previewSceneCount, priceGroupFor, priceOf, variantFor } from "@/lib/experiment";
import { DEDICATION_MAX, SAYING_MAX, cleanDedication, cleanSaying, defaultDedication } from "@/lib/voice-check";

const RELATIONSHIPS = ["Mom", "Dad", "Grandma", "Grandpa", "Aunt / Uncle", "Family friend", "Other"];
// The child's age, in half-year steps for the little ones (0.5 = under one). It goes into every prompt,
// because without it the models draw a generic 4–5-year-old.
const AGES: [number, string][] = [
  [0.5, "Under 1"],
  [1, "1"],
  [1.5, "1½"],
  [2, "2"],
  [2.5, "2½"],
  [3, "3"],
  [3.5, "3½"],
  ...[4, 5, 6, 7, 8, 9, 10, 11, 12].map((n): [number, string] => [n, String(n)]),
];
const LOOKS = [
  { key: "real", icon: "📸", title: "Real-life", text: "Looks just like them, like a live-action film" },
  { key: "toon", icon: "🧸", title: "Animated", text: "3D cartoon-movie style" },
] as const;
const STEP_TITLES = ["The hero", "Photos", "Your email"];
const MAX_TRIES = 3; // generations per draft (first + 2 more); the server also rate-limits
const FREE_RETAKES = 3; // "Not like them? Repaint" on single scenes, per draft
const DRAFT_TTL = 7 * 24 * 3600 * 1000;

type Asset = { ref: string; url: string };
type SceneState = Asset | null | false; // null = still painting, false = failed
type Look = (typeof LOOKS)[number]["key"];
type Clip = { state: "idle" | "working" | "done" | "failed"; url?: string; job?: string; error?: string };
/** Studio: the narrator's recording of every scene (same order as the story's scenes). */
type Narration = { lang: Lang; name: string; voice: string; urls: string[] };
/**
 * Task 12: the dedication the family heard, with the name, spelling and words it was recorded with. It counts as
 * heard only while the form still says exactly that; `confirmedAt` is their "Sounds right".
 */
type VoiceCheck = { ref: string; url: string; name: string; saying: string; dedication: string; firstHeardAt: number; confirmedAt: number | null };

// Everything needed to pick up where the parent left off (refresh, back from checkout, came back later).
type Draft = {
  v: 3;
  /** Random id of this draft: the server keeps one order (and one open checkout) per draft. */
  id: string;
  step: number;
  name: string;
  /** Age in years (half-year steps; 0.5 = under one), or null when not given (older drafts). */
  age: number | null;
  relationship: string;
  occasion: string;
  email: string;
  consent: boolean;
  look: Look;
  phase: "form" | "working" | "reveal" | "error";
  stage: "upload" | "avatar" | "scenes";
  stageAt: number;
  photoRefs: string[];
  avatarJob: string;
  avatar: Asset | null;
  sceneJobs: string[];
  scenes: SceneState[];
  tries: number;
  offer: OfferKey;
  clip: Clip;
  /** Studio: a 10-second animated shot per scene, for the cut of the whole movie. */
  shots: Clip[];
  /** Studio: portrait variants to pick from, and their jobs. */
  portraits: SceneState[];
  portraitJobs: string[];
  /** Face-check score (0–10) of each painted scene; null when unchecked. */
  faces: (number | null)[];
  /** Single scenes the family repainted from the preview. */
  retakes: number;
  narration: Narration | null;
  /** Studio: a freshly composed soundtrack, until it's pinned in the story template. */
  music: string;
  /** Every job this preview has polled (repaints too): "Delete my photos" deletes their results by job id. */
  jobs: string[];
  /** Paid requests whose answer hasn't arrived yet, by action: a retry sends the same key (Q03, see `keyed`). */
  pending?: Record<string, { key: string; sig: string }>;
  /** Task 13: private links of the trailer videos our server made for this preview (newest last). */
  trailers?: string[];
  /**
   * The frames test (task 11): which preview this draft shows (f3: portrait + 2 scenes and a question; f7: every
   * scene), and whether it counts in the test. Set when the preview is created; absent = f7, not counted.
   */
  frames?: { variant: Variant; counted: boolean };
  /** Task 12: how the name is said, for the narrator ("MY-uh"); "" when it is said as written. */
  saying: string;
  /** The movie's last line as the family wrote it; null until they edit it (the default names who it is from). */
  dedication: string | null;
  voiceCheck: VoiceCheck | null;
  error: string;
  savedAt: number;
};

const blank = (): Draft => ({
  v: 3,
  id: "",
  step: 1,
  name: "",
  age: null,
  relationship: "",
  occasion: "",
  email: "",
  consent: false,
  look: "real",
  phase: "form",
  stage: "upload",
  stageAt: 0,
  photoRefs: [],
  avatarJob: "",
  avatar: null,
  sceneJobs: [],
  scenes: [],
  tries: 0,
  offer: "single",
  clip: { state: "idle" },
  shots: [],
  portraits: [],
  portraitJobs: [],
  faces: [],
  retakes: 0,
  narration: null,
  music: "",
  jobs: [],
  saying: "",
  dedication: null,
  voiceCheck: null,
  error: "",
  savedAt: 0,
});

/**
 * A copy of the scenes with scene `i` set. A short preview (task 11) holds only its first scenes: one past its end
 * (the studio repainting it) fills the gap with "not painted", which the full movie paints.
 */
function setScene(scenes: SceneState[], i: number, value: SceneState): SceneState[] {
  const next = [...scenes];
  while (next.length <= i) next.push(false);
  next[i] = value;
  return next;
}

/** A copy of `shots` with shot `i` replaced (holes filled in, so it survives JSON). */
function setShot(shots: Clip[], i: number, shot: Clip): Clip[] {
  const out = Array.from({ length: Math.max(shots.length, i + 1) }, (_, k): Clip => shots[k] ?? { state: "idle" });
  out[i] = shot;
  return out;
}

const isImage = (f: File) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name);

class JobFailed extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Date.now();

/** The draft as saved on this device (another tab may have written it). */
function savedDraft(key: string): { id?: unknown; photoRefs?: unknown } | null {
  try {
    const x = JSON.parse(localStorage.getItem(key) ?? "null");
    return x && typeof x === "object" ? x : null;
  } catch {
    return null;
  }
}

/** Uploads the kept part of a photo (crop and rotation applied, no hidden data). Counted per device (X-Draft). */
async function uploadPhoto(p: Photo): Promise<string> {
  const form = new FormData();
  form.append("photo", await forUpload(p.file, p.crop), "photo.jpg");
  const headers: Record<string, string> = draftForRequests ? { "X-Draft": draftForRequests } : {};
  const r = await fetch("/api/upload", { method: "POST", headers, body: form });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Upload failed. Please check your connection and try again.");
  return data.ref as string;
}

/** The photo step's anonymous events (task 10): never a name, a photo or a file name. */
function photoEvent(event: "started" | "rejected" | "heic", reason?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (draftForRequests) headers["X-Draft"] = draftForRequests;
  void fetch("/api/events", { method: "POST", headers, body: JSON.stringify({ event, reason }), keepalive: true }).catch(() => undefined);
}

/**
 * A check that the page still shows the same preview as when it was taken. "Start over" and "Delete my photos" make
 * a new preview: a late answer or poll for the old one must not land in it (Codex review, stage 4).
 */
function sameAs(preview: { current: number }): () => boolean {
  const at = preview.current;
  return () => preview.current === at;
}

/** The draft this page works on: sent as X-Draft so the server can count a preview's spend anonymously (task 08). */
let draftForRequests = "";
/** The draft's group in the frames test, when it counts (X-Variant, task 11). */
let variantForRequests = "";

/** The anonymous session id on this device (task 11): one per page even without storage (see `anonKeeper`). */
const anonId = anonKeeper(
  () => localStorage,
  () => crypto.randomUUID(),
);

/**
 * Which preview a new draft gets (task 11). The studio always sees every scene; `?frames=3|7` shows the team a
 * variant without counting it; otherwise, while the test runs, the session's own stable group (counted once).
 */
function framesFor(search: string): Draft["frames"] {
  if (new URLSearchParams(search).has("studio")) return { variant: "f7", counted: false };
  const forced = forcedVariant(search);
  if (forced) return { variant: forced, counted: false };
  if (!framesTestOn()) return undefined;
  const anon = anonId();
  return { variant: variantFor(anon), counted: true };
}

/** A session that opens a story's form while the test runs: counted once per session, in its group (task 11). */
function visitEvent() {
  const anon = anonId();
  try {
    if (sessionStorage.getItem("tmm:visit") === anon) return; // already sent from this tab (the server counts once anyway)
    sessionStorage.setItem("tmm:visit", anon);
  } catch {
    /* private mode: send it; the server counts a session once */
  }
  void fetch("/api/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event: "visit", anon }),
    keepalive: true,
  }).catch(() => undefined);
}

/** A refusal from our server, with its machine-readable code when it gave one ("deleted", "name_check", …). */
class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

async function postJson<T>(url: string, body: unknown, requestKey = ""): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (draftForRequests) headers["X-Draft"] = draftForRequests;
  if (variantForRequests) headers["X-Variant"] = variantForRequests;
  if (requestKey) headers["X-Request-Key"] = requestKey;
  const r = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || "Something went wrong. Please try again.", typeof data.code === "string" ? data.code : "");
  return data as T;
}

/** The movie's last line: what the family wrote, or the default for this name and relationship (task 12). */
const dedicationOf = (d: Pick<Draft, "dedication" | "name" | "relationship">) =>
  d.dedication ?? defaultDedication(cleanName(d.name) ?? (d.name.trim() || "your child"), d.relationship);

/** The recording the family heard, if the form still says exactly what it was recorded with. */
function heardNow(d: Draft): VoiceCheck | null {
  const v = d.voiceCheck;
  if (!v) return null;
  const same = v.name === cleanName(d.name) && v.saying === cleanSaying(d.saying) && v.dedication === cleanDedication(dedicationOf(d));
  return same ? v : null;
}

/** "Sounds right" (task 12): counted once per preview, with the time since the first listen. No name is sent. */
function nameConfirmedEvent(ms: number) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (draftForRequests) headers["X-Draft"] = draftForRequests;
  void fetch("/api/events", { method: "POST", headers, body: JSON.stringify({ event: "name_confirmed", ms }), keepalive: true }).catch(() => undefined);
}

/** Polls a preview job of draft `owner` until it is done. */
async function waitFor(owner: string, requestId: string, kind: "image" | "video", timeoutMs: number, alive: () => boolean): Promise<Asset> {
  if (!requestId) throw new JobFailed("This picture couldn't be sent to the studio."); // the server couldn't submit it
  notePolledJob(owner, requestId); // saved into that draft (`jobs`) with its next update
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(kind === "video" ? 5000 : 2500);
    if (!alive()) throw new Error("cancelled");
    const r = await fetch(`/api/job?id=${encodeURIComponent(requestId)}&kind=${kind}`)
      .then((x) => x.json())
      .catch(() => null); // network blip: just poll again
    if (r?.status === "done") return { ref: r.ref, url: r.url };
    if (r?.status === "failed") throw new JobFailed("This picture couldn't be created.");
  }
  throw new Error("This is taking longer than usual. Tap “Try again” to keep waiting.");
}

type Face = { score: number | null; pass: boolean };

/** Does the child in this picture still look like the photos? Fails open. */
async function faceCheck(photoRefs: string[], imageRef: string): Promise<Face> {
  return postJson<Face>("/api/preview/check", { photoRefs, imageRef }).catch(() => ({ score: null, pass: true }));
}

type Send = <T>(url: string, body: unknown) => Promise<T>;

type SceneOrder = { avatarRef: string; photoRefs: string[]; story: string; look: Look; age: number | null; only: string[] };

/** Paint one scene once more (same prompt, new seed) and wait for it. */
async function paintScene(owner: string, order: SceneOrder, alive: () => boolean, send: Send = postJson): Promise<Asset> {
  const r = await send<{ jobs: { requestId: string }[] }>("/api/preview/scenes", order);
  return waitFor(owner, r.jobs[0].requestId, "image", 4 * 60_000, alive);
}

/**
 * Face-check a painted scene. When the child doesn't look like themselves (a new face, a different
 * child), paint the scene once more and keep whichever looks more like them. ~$0.002 a check.
 */
async function keepLikeness(first: Asset, photoRefs: string[], again: () => Promise<Asset>): Promise<{ asset: Asset; score: number | null }> {
  const face = await faceCheck(photoRefs, first.ref);
  if (face.pass) return { asset: first, score: face.score };
  const retake = await again().catch(() => null);
  if (!retake) return { asset: first, score: face.score };
  const face2 = await faceCheck(photoRefs, retake.ref);
  return (face2.score ?? 0) > (face.score ?? 0) ? { asset: retake, score: face2.score } : { asset: first, score: face.score };
}

/** `salesOpen` comes from the server: when ordering is closed the order card says so instead of offering checkout. */
export default function Wizard({ story, salesOpen }: { story: Story; salesOpen: boolean }) {
  const storageKey = `tmm:draft:${story.slug}`;
  const dRef = useRef<Draft>(blank());
  const [d, setD] = useState<Draft>(blank);
  const [loaded, setLoaded] = useState(false);
  const photosRef = useRef<Photo[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [paying, setPaying] = useState(false);
  // Task 14: the pack price this session sees while the price test runs (its stable group), else the standard one.
  const [packCents, setPackCents] = useState<number>(OFFERS.pack3.priceCents);
  const priceFor = (k: OfferKey) => (k === "pack3" ? packCents : OFFERS[k].priceCents);
  // Task 14/15: a gift or pack code (prefilled from a gift card opened on this device).
  const [code, setCode] = useState("");
  const [codeOpen, setCodeOpen] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of this device's group and saved code after hydration
    if (PACK_PRICE_TEST) setPackCents(priceOf(priceGroupFor(anonId())));
    try {
      const saved = localStorage.getItem("tmm:code");
      if (saved) {
        setCode(saved);
        setCodeOpen(true);
      }
    } catch {
      /* no storage */
    }
  }, []);
  const [payError, setPayError] = useState("");
  const [hearing, setHearing] = useState(false); // the narrator is recording the dedication (task 12)
  const [nameError, setNameError] = useState("");
  const audioRef = useRef<HTMLAudioElement>(null);
  const sayingRef = useRef<HTMLInputElement>(null);
  const justRecorded = useRef(""); // the recording the family just asked for: it plays once it has loaded
  const [show, setShow] = useState<"" | "trailer" | "film">("");
  const [studio, setStudio] = useState(false);
  const [narr, setNarr] = useState<{ lang: Lang; name: string; voice: string }>({ lang: "en", name: "", voice: VOICES[0] });
  const [studioBusy, setStudioBusy] = useState<"" | "voice" | "music" | "portrait">("");
  const [studioError, setStudioError] = useState("");
  const [newPhotos, setNewPhotos] = useState(false);
  const [preparing, setPreparing] = useState(0); // photos being opened on the device
  const [cropping, setCropping] = useState<string | null>(null); // the photo in the crop dialog
  const photoStarted = useRef(""); // the draft whose first photo was counted (task 10)
  const [now, setNow] = useState(0);
  const run = useRef(0);
  const preview = useRef(0); // which preview this page shows: a new one after "Start over" or a delete (see sameAs)

  const update = useCallback(
    (patch: Partial<Draft> | ((cur: Draft) => Partial<Draft>)) => {
      const cur = dRef.current;
      const next = { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) };
      // A draft gets its id the first time it is saved, so every tab that later opens it shares one order.
      if (!next.id) next.id = crypto.randomUUID();
      draftForRequests = next.id;
      variantForRequests = next.frames?.counted ? next.frames.variant : "";
      const polled = polledJobs(next.id); // only this draft's
      if (polled.length) next.jobs = [...new Set([...(next.jobs ?? []), ...polled])].slice(-100);
      dRef.current = next;
      setD(next);
      try {
        localStorage.setItem(storageKey, JSON.stringify({ ...next, savedAt: Date.now() }));
      } catch {
        /* private mode: the flow still works, it just won't survive a reload */
      }
    },
    [storageKey],
  );

  // Q03: a paid request keeps its key in the draft (saved at once) until its answer arrives. A retry after a lost
  // answer, or after a reload, sends the same key, and the server answers as it did the first time: no new job and
  // no new spend. A different request (other inputs) gets a new key.
  const keyed = useCallback(
    (action: string): Send =>
      async <T,>(url: string, body: unknown): Promise<T> => {
        const sig = JSON.stringify(body);
        const held = dRef.current.pending?.[action];
        const key = held && held.sig === sig ? held.key : crypto.randomUUID();
        if (held?.key !== key) update((c) => ({ pending: { ...(c.pending ?? {}), [action]: { key, sig } } }));
        const r = await postJson<T>(url, body, key);
        update((c) => {
          const rest = { ...(c.pending ?? {}) };
          delete rest[action];
          return { pending: rest };
        });
        return r;
      },
    [update],
  );

  // Task 13: sends the trailer's layers and soundtrack; our server makes the video and answers with its private link.
  const exportTrailer = useCallback(
    async (form: FormData): Promise<string> => {
      const plan = JSON.parse(String(form.get("plan") ?? "{}")) as object;
      form.set("plan", JSON.stringify({ ...plan, story: story.slug }));
      const headers: Record<string, string> = { "X-Request-Key": crypto.randomUUID() };
      if (draftForRequests) headers["X-Draft"] = draftForRequests;
      const r = await fetch("/api/trailer", { method: "POST", headers, body: form });
      const data = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !data.url) throw new Error(data.error || "We couldn't start the video. Please try again.");
      const url = data.url;
      update((c) => ({ trailers: [...(c.trailers ?? []), url].slice(-5) }));
      return url;
    },
    [story.slug, update],
  );

  const setPhotoList = (list: Photo[]) => {
    photosRef.current = list;
    setPhotos(list);
  };

  const pipeline = useCallback(async () => {
    const id = ++run.current;
    const alive = () => run.current === id;
    try {
      // 1. Upload the photos (once; refs are reused for retries).
      if (!dRef.current.photoRefs.length) {
        const list = [...photosRef.current].sort((a, b) => a.slot - b.slot);
        if (!list.length) {
          update({ phase: "form", step: 2 });
          setFormError("Please add the photos again (they aren't kept when the page reloads).");
          return;
        }
        update({ phase: "working", stage: "upload", stageAt: nowMs() });
        const refs = await Promise.all(list.map((p) => uploadPhoto(p)));
        if (!alive()) return;
        update({ photoRefs: refs });
      }

      // 2. The hero portrait.
      if (!dRef.current.avatar) {
        update({ phase: "working", stage: "avatar", stageAt: nowMs() });
        let job = dRef.current.avatarJob;
        if (!job) {
          const c = dRef.current;
          job = (await keyed("avatar")<{ requestId: string }>("/api/preview/avatar", { photoRefs: c.photoRefs, look: c.look, age: c.age }))
            .requestId;
          if (!alive()) return;
          update({ avatarJob: job });
        }
        try {
          const hero = await waitFor(dRef.current.id, job, "image", 4 * 60_000, alive);
          if (!alive()) return;
          update({ avatar: hero });
        } catch (e) {
          if (e instanceof JobFailed) update({ avatarJob: "" }); // resubmit on retry
          throw e;
        }
      }

      // 3. The story's scenes, painted in parallel: all of them, or only the first two in the frames test's short
      // preview (task 11; the rest are painted for the full movie). Jobs and scenes are by position in the story.
      let jobs = dRef.current.sceneJobs;
      if (!jobs.length) {
        const c = dRef.current;
        const shown = previewSceneCount(c.frames?.variant, story.scenes.length);
        update({ phase: "working", stage: "scenes", stageAt: nowMs() });
        const r = await keyed("scenes")<{ jobs: { requestId: string }[] }>("/api/preview/scenes", {
          avatarRef: c.avatar!.ref,
          photoRefs: c.photoRefs,
          story: story.slug,
          look: c.look,
          age: c.age,
          ...(shown < story.scenes.length ? { only: story.scenes.slice(0, shown).map((sc) => sc.key) } : {}),
        });
        if (!alive()) return;
        jobs = r.jobs.map((j) => j.requestId);
        update({ sceneJobs: jobs, scenes: jobs.map(() => null) });
      }
      update({ phase: "reveal" });
      await Promise.all(
        jobs.map(async (job, i) => {
          if (dRef.current.scenes[i]) return;
          const first = await waitFor(dRef.current.id, job, "image", 4 * 60_000, alive).catch(() => null);
          if (!alive()) return;
          const c = dRef.current;
          const order = { avatarRef: c.avatar!.ref, photoRefs: c.photoRefs, story: story.slug, look: c.look, age: c.age, only: [story.scenes[i].key] };
          const kept = first ? await keepLikeness(first, c.photoRefs, () => paintScene(c.id, order, alive, keyed(`repaint-auto:${i}`))) : null;
          if (!alive()) return;
          update((cur) => ({
            scenes: cur.scenes.map((v, j) => (j === i ? (kept?.asset ?? false) : v)),
            faces: story.scenes.map((_, j) => (j === i ? (kept?.score ?? null) : (cur.faces[j] ?? null))),
          }));
        }),
      );
    } catch (e) {
      if (!alive() || (e instanceof Error && e.message === "cancelled")) return;
      update({ phase: "error", error: e instanceof Error ? e.message : "Something went wrong." });
    }
  }, [story.slug, story.scenes, update, keyed]);

  const resumeClip = useCallback(
    async (job: string, mine: () => boolean = sameAs(preview)) => {
      try {
        const v = await waitFor(dRef.current.id, job, "video", 8 * 60_000, () => run.current >= 0 && mine());
        if (mine()) update({ clip: { state: "done", url: v.url, job } });
      } catch {
        if (run.current >= 0 && mine()) update({ clip: { state: "failed" } });
      }
    },
    [update],
  );

  const resumeShot = useCallback(
    async (i: number, job: string, same: () => boolean = sameAs(preview)) => {
      const mine = (c: Draft) => same() && c.shots[i]?.job === job; // ignore it if the preview was redone meanwhile
      try {
        const v = await waitFor(dRef.current.id, job, "video", 12 * 60_000, () => run.current >= 0 && same());
        update((c) => (mine(c) ? { shots: setShot(c.shots, i, { state: "done", url: v.url, job }) } : {}));
      } catch {
        if (run.current >= 0) update((c) => (mine(c) ? { shots: setShot(c.shots, i, { state: "failed" }) } : {}));
      }
    },
    [update],
  );

  const resumePortrait = useCallback(
    async (i: number, job: string, mine: () => boolean = sameAs(preview)) => {
      const asset = await waitFor(dRef.current.id, job, "image", 4 * 60_000, () => run.current >= 0 && mine()).catch(() => false as const);
      if (mine()) update((c) => (c.portraitJobs[i] === job ? { portraits: c.portraits.map((v, j) => (j === i ? asset : v)) } : {}));
    },
    [update],
  );

  // Restore a saved draft (and resume any pictures still being painted).
  useEffect(() => {
    let saved: Draft | null = null;
    try {
      const x = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if ((x?.v === 2 || x?.v === 3) && Date.now() - x.savedAt < DRAFT_TTL) saved = { ...blank(), ...x };
      // An option that is no longer sold (the pack, while it is off) falls back to the single movie.
      if (saved && !onSale(saved.offer)) saved = { ...saved, offer: "single" };
      // Drafts saved before ids existed get one now, and keep it (written back at once, before another tab can).
      if (saved && !saved.id) {
        saved = { ...saved, id: crypto.randomUUID() };
        localStorage.setItem(storageKey, JSON.stringify(saved));
      }
      // v2 drafts had a 4-step form with "The occasion" as step 2.
      if (saved && x.v === 2) saved = { ...saved, v: 3, step: ([1, 2, 2, 3] as const)[Math.min(3, Math.max(0, x.step - 1))] };
    } catch {
      /* ignore */
    }
    if (saved) {
      dRef.current = saved;
      draftForRequests = saved.id;
      variantForRequests = saved.frames?.counted ? saved.frames.variant : "";
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from localStorage after hydration
      setD(saved);
      if (saved.phase === "working" || (saved.phase === "reveal" && saved.scenes.some((s) => s === null))) void pipeline();
      if (saved.clip.state === "working" && saved.clip.job) void resumeClip(saved.clip.job);
      saved.shots.forEach((s, i) => {
        if (s.state === "working" && s.job) void resumeShot(i, s.job);
      });
      saved.portraits.forEach((p, i) => {
        if (p === null && saved.portraitJobs[i]) void resumePortrait(i, saved.portraitJobs[i]);
      });
      if (new URLSearchParams(window.location.search).has("cancelled") && saved.phase === "reveal") {
        setNotice("No worries, your preview is saved here. Order whenever you're ready.");
      }
    }
    // The studio tools (animating the whole movie) are for the team: /create/<story>?studio=1
    if (new URLSearchParams(window.location.search).has("studio")) setStudio(true);
    // The frames test (task 11): this session opened a story's form.
    else if (framesTestOn() && !forcedVariant(window.location.search)) visitEvent();
    setLoaded(true);
    return () => {
      run.current = -1; // stop polling when leaving the page
    };
  }, [pipeline, resumeClip, resumePortrait, resumeShot, storageKey]);

  // Keep the screen awake while the studio is working (mobile), and tick the progress bar.
  useEffect(() => {
    if (d.phase !== "working") return;
    const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } };
    let lock: { release(): Promise<void> } | null = null;
    nav.wakeLock
      ?.request("screen")
      .then((l) => (lock = l))
      .catch(() => undefined);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(t);
      lock?.release().catch(() => undefined);
    };
  }, [d.phase]);

  useEffect(
    () => () =>
      photosRef.current.forEach((p) => {
        URL.revokeObjectURL(p.baseUrl);
        if (p.url !== p.baseUrl) URL.revokeObjectURL(p.url);
      }),
    [],
  );

  const childName = d.name.trim() || "your child";
  const cropPhoto = cropping ? photos.find((p) => p.id === cropping) : undefined;
  const cropDialog = cropPhoto ? (
    <CropDialog
      key={cropPhoto.id}
      src={cropPhoto.baseUrl}
      width={cropPhoto.width}
      height={cropPhoto.height}
      initial={cropPhoto.crop}
      name={childName}
      onDone={(c) => void applyCrop(cropPhoto.id, c)}
      onCancel={() => setCropping(null)}
    />
  ) : null;
  const scrollTop = () => window.scrollTo({ top: 0, behavior: "smooth" });

  function next(e?: React.FormEvent) {
    e?.preventDefault();
    setFormError("");
    const s = d.step;
    if (s === 1 && !d.name.trim()) return setFormError("Please add the child's first name.");
    if (s === 1 && !cleanName(d.name)) return setFormError(NAME_HINT);
    if (s === 1 && d.age === null) return setFormError(`Please choose how old ${childName} is.`);
    if (s === 1 && !d.relationship) return setFormError(`Please choose who you are to ${childName}.`);
    if (s === 2 && preparing) return setFormError("Your photo is still opening. One moment…");
    if (s === 2 && !photos.length && !d.photoRefs.length) return setFormError(`Please add a photo of ${childName}.`);
    if (s === 2 && !d.consent) return setFormError("Please confirm you have permission to use these photos.");
    if (s === 3) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(d.email.trim())) return setFormError("Please enter a valid email address.");
      const frames = framesFor(window.location.search);
      update((c) => ({
        phase: "working",
        frames,
        stage: c.photoRefs.length ? "avatar" : "upload",
        stageAt: Date.now(),
        error: "",
        tries: c.tries + 1,
        avatar: null,
        avatarJob: "",
        sceneJobs: [],
        faces: [],
        scenes: [],
        clip: { state: "idle" },
        shots: [],
      }));
      scrollTop();
      void pipeline();
      return;
    }
    update({ step: s + 1 });
    scrollTop();
  }

  const revoke = (p: Photo) => {
    URL.revokeObjectURL(p.baseUrl);
    if (p.url !== p.baseUrl) URL.revokeObjectURL(p.url);
  };

  /** Puts an opened photo into the slot asked for (or the first free one), in place of `replace` if given. */
  function place(p: Awaited<ReturnType<typeof prepare>>, wanted?: number, replace?: string): boolean {
    const old = replace ? photosRef.current.find((x) => x.id === replace) : undefined;
    const list = old ? photosRef.current.filter((x) => x !== old) : photosRef.current;
    const taken = new Set(list.map((x) => x.slot));
    const free = SLOTS.map((_, i) => i).filter((i) => !taken.has(i));
    if (!free.length) return false;
    if (old) revoke(old);
    const slot = old ? old.slot : wanted !== undefined && free.includes(wanted) ? wanted : free[0];
    const url = URL.createObjectURL(p.file);
    const photo: Photo = { id: crypto.randomUUID(), file: p.file, baseUrl: url, url, slot, width: p.width, height: p.height, short: p.short, crop: null, checks: p.checks };
    setPhotoList([...list, photo]);
    if (dRef.current.phase === "form") update({ photoRefs: [] }); // a new set of photos gets uploaded fresh
    return true;
  }

  // Photos fill the guided slots: the tapped one first, then the free ones in order. Several can be picked at once
  // in the file dialog, or dragged onto the slots. Task 10: each is opened on the device first (turned upright, HEIC
  // converted, a clean working copy kept) and checked for blur, darkness and resolution: hints, never a block.
  // A photo that can't be opened is turned away with a way that works.
  async function addPhotos(list: File[], slot?: number, replace?: string) {
    const files = list.filter(isImage);
    if (list.length && !files.length) return setFormError("Please choose JPG, PNG or WebP photos.");
    const room = MAX_PHOTOS - photosRef.current.length + (replace ? 1 : 0);
    if (!room) return setFormError(`You already have ${MAX_PHOTOS} photos. Remove one to add another.`);
    const take = files.slice(0, room);
    if (!take.length) return;
    setFormError(files.length > room ? `Adding the first ${room} photo${room > 1 ? "s" : ""}: ${MAX_PHOTOS} is the most we use.` : "");
    if (photoStarted.current !== dRef.current.id) {
      photoStarted.current = dRef.current.id;
      photoEvent("started");
    }
    const mine = sameAs(preview); // "Start over" meanwhile: these photos belong to the old preview
    setPreparing((n) => n + take.length);
    let error = "";
    // One at a time: a phone can run out of memory opening several big photos at once.
    for (const [k, file] of take.entries()) {
      try {
        const p = await prepare(file);
        if (!mine()) continue;
        if (p.heic) photoEvent("heic");
        if (!place(p, k === 0 ? slot : undefined, k === 0 ? replace : undefined)) error ||= `You already have ${MAX_PHOTOS} photos. Remove one to add another.`;
      } catch (e) {
        photoEvent("rejected", e instanceof PhotoError ? e.reason : "unreadable");
        error ||= e instanceof Error && e.message ? e.message : "This photo couldn't be opened.";
      } finally {
        setPreparing((n) => Math.max(0, n - 1));
      }
    }
    if (error && mine()) setFormError(error);
  }

  function removePhoto(id: string) {
    const p = photosRef.current.find((x) => x.id === id);
    if (!p) return;
    revoke(p);
    let rest = photosRef.current.filter((x) => x !== p);
    // The main photo goes: the next one takes its place, so the form never shows extra angles without a main photo.
    if (p.slot === 0 && rest.length) {
      const first = rest.reduce((a, b) => (b.slot < a.slot ? b : a));
      rest = rest.map((x) => (x === first ? { ...x, slot: 0 } : x));
    }
    setPhotoList(rest);
    if (dRef.current.phase === "form") update({ photoRefs: [] });
  }

  /** Task 10: keep only the crop (and rotation) of a photo, then check the kept part again. */
  async function applyCrop(id: string, crop: Crop) {
    setCropping(null);
    const p = photosRef.current.find((x) => x.id === id);
    if (!p) return;
    const keep = isWhole(crop) && crop.rotate === 0 ? null : crop;
    const view = await previewOf(p.file, keep, p.short).catch(() => null);
    const now = photosRef.current.find((x) => x.id === id);
    if (!view || !now) {
      if (view) URL.revokeObjectURL(view.url); // removed meanwhile
      if (!view) setFormError("This crop couldn't be made. Please try again.");
      return;
    }
    if (now.url !== now.baseUrl) URL.revokeObjectURL(now.url);
    setPhotoList(photosRef.current.map((x) => (x.id === id ? { ...x, crop: keep, url: view.url, checks: view.checks } : x)));
    if (dRef.current.phase === "form") update({ photoRefs: [] }); // the kept part is a new photo to upload
  }

  function retry() {
    update({ phase: "working", error: "", stageAt: Date.now() });
    scrollTop();
    void pipeline();
  }

  function regenerate() {
    update((c) => ({
      tries: c.tries + 1,
      avatar: null,
      avatarJob: "",
      sceneJobs: [],
      faces: [],
      scenes: [],
      clip: { state: "idle" },
      shots: [],
      phase: "working",
      stage: "avatar",
      stageAt: Date.now(),
    }));
    scrollTop();
    void pipeline();
  }

  async function deletePreview() {
    if (!window.confirm("Delete your photos and this preview from our servers? This can't be undone.")) return;
    let kept = 0;
    try {
      // The job ids too: a result still being collected is fenced on the server and never kept.
      const r = await postJson<{ ordersKept?: number }>("/api/erase", { refs: previewRefs(dRef.current), jobs: draftJobs(dRef.current), draft: dRef.current.id });
      kept = r.ordersKept ?? 0;
    } catch (e) {
      update({ error: e instanceof Error ? e.message : "We couldn't delete everything right now. Please try again." });
      return;
    }
    forgetPolledJobs(dRef.current.id);
    startOver(); // a new draft, with none of the old one's jobs or files
    // A paid order keeps its own copy to make the movie; the preview's are gone.
    if (kept) setNotice("Your preview is deleted. Your order keeps its own copy of the photos to make your movie. To delete that too, contact us.");
  }

  function startOver() {
    run.current++;
    preview.current++;
    update(startOverPatch()); // a new preview is a new draft: never the (maybe paid) order of the old one
    photosRef.current.forEach(revoke);
    setPhotoList([]);
    scrollTop();
  }

  async function makeClip() {
    const i = dRef.current.scenes.findIndex(Boolean);
    if (i < 0) return;
    const mine = sameAs(preview);
    update({ clip: { state: "working" } });
    try {
      const { requestId } = await keyed("clip")<{ requestId: string }>("/api/preview/clip", {
        imageRef: (dRef.current.scenes[i] as Asset).ref,
        story: story.slug,
        scene: story.scenes[i].key,
        look: dRef.current.look,
        age: dRef.current.age,
      });
      if (!mine()) return; // deleted or started over meanwhile: not the new preview's
      update({ clip: { state: "working", job: requestId } });
      await resumeClip(requestId, mine);
    } catch (e) {
      if (mine()) update({ clip: { state: "failed", error: e instanceof Error ? e.message : undefined } });
    }
  }

  async function shootScene(i: number) {
    const s = dRef.current.scenes[i];
    if (!s) return;
    const mine = sameAs(preview);
    try {
      const { requestId } = await keyed(`shot:${i}`)<{ requestId: string }>("/api/preview/clip", {
        imageRef: s.ref,
        story: story.slug,
        scene: story.scenes[i].key,
        look: dRef.current.look,
        age: dRef.current.age,
        long: true,
      });
      if (!mine()) return;
      update((cur) => ({ shots: setShot(cur.shots, i, { state: "working", job: requestId }) }));
      await resumeShot(i, requestId, mine);
    } catch (e) {
      const error = e instanceof Error ? e.message : undefined;
      if (mine()) update((cur) => ({ shots: setShot(cur.shots, i, { state: "failed", error }) }));
    }
  }

  // Studio: re-animate one scene (its old shot is replaced).
  function reshoot(i: number) {
    update((cur) => ({ shots: setShot(cur.shots, i, { state: "working" }) }));
    void shootScene(i);
  }

  // Studio: repaint one scene with the current portrait and age. Its shot no longer matches, so it's reset.
  async function repaintScene(i: number, onError: (m: string) => void = setStudioError) {
    const c = dRef.current;
    if (!c.avatar) return;
    const mine = sameAs(preview);
    update((cur) => ({ scenes: setScene(cur.scenes, i, null), shots: setShot(cur.shots, i, { state: "idle" }) }));
    try {
      const r = await keyed(`repaint:${i}`)<{ jobs: { requestId: string }[] }>("/api/preview/scenes", {
        avatarRef: c.avatar.ref,
        photoRefs: c.photoRefs,
        story: story.slug,
        look: c.look,
        age: c.age,
        only: [story.scenes[i].key],
      });
      const job = r.jobs[0].requestId;
      if (!mine()) return;
      update((cur) => ({ sceneJobs: story.scenes.map((_, j) => (j === i ? job : (cur.sceneJobs[j] ?? ""))) }));
      const asset = await waitFor(dRef.current.id, job, "image", 4 * 60_000, () => run.current >= 0 && mine()).catch(() => false as const);
      const face = asset ? await faceCheck(c.photoRefs, asset.ref) : null;
      if (!mine()) return;
      update((cur) =>
        cur.sceneJobs[i] === job
          ? {
              scenes: setScene(cur.scenes, i, asset),
              faces: story.scenes.map((_, j) => (j === i ? (face?.score ?? null) : (cur.faces[j] ?? null))),
            }
          : {},
      );
    } catch (e) {
      if (!mine()) return;
      onError(e instanceof Error ? e.message : "The studio is busy.");
      update((cur) => ({ scenes: setScene(cur.scenes, i, false) }));
    }
  }

  // The family's own "doesn't look like them" button on a preview scene (a few free ones).
  function retakeScene(i: number) {
    if (dRef.current.retakes >= FREE_RETAKES) return;
    update((c) => ({ retakes: c.retakes + 1 }));
    void repaintScene(i, setNotice);
  }

  // Studio: swap in a new set of photos, then paint 4 fresh portraits from them.
  async function swapPhotos() {
    const list = [...photosRef.current].sort((a, b) => a.slot - b.slot);
    if (!list.length) return;
    setStudioBusy("portrait");
    setStudioError("");
    try {
      const refs = await Promise.all(list.map((p) => uploadPhoto(p)));
      update({ photoRefs: refs, portraits: [], portraitJobs: [] });
      list.forEach(revoke);
      setPhotoList([]);
      setNewPhotos(false);
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : "Upload failed.");
      setStudioBusy("");
      return;
    }
    await makePortraits();
  }

  // Studio: 4 portrait variants at once ($0.16) to pick the one most like the child.
  async function makePortraits() {
    const c = dRef.current;
    const mine = sameAs(preview);
    setStudioBusy("portrait");
    setStudioError("");
    try {
      const r = await keyed("portraits")<{ requestIds: string[] }>("/api/preview/avatar", {
        photoRefs: c.photoRefs,
        look: c.look,
        age: c.age,
        count: 4,
      });
      if (mine()) {
        update({ portraitJobs: r.requestIds, portraits: r.requestIds.map(() => null) });
        await Promise.all(r.requestIds.map((job, i) => resumePortrait(i, job, mine)));
      }
    } catch (e) {
      if (mine()) setStudioError(e instanceof Error ? e.message : "The studio is busy.");
    }
    setStudioBusy("");
  }

  // Studio: animate every painted scene into a 10-second shot, for the cut of the whole movie.
  async function makeFilm() {
    const c = dRef.current;
    const todo = story.scenes.map((_, i) => i).filter((i) => c.scenes[i] && !["done", "working"].includes(c.shots[i]?.state));
    if (!todo.length) return;
    let shots = c.shots;
    for (const i of todo) shots = setShot(shots, i, { state: "working" });
    update({ shots });
    await Promise.all(todo.map(shootScene));
  }

  async function narrate() {
    const name = narr.name.trim() || dRef.current.name.trim();
    const mine = sameAs(preview); // the preview the recordings belong to (the server deletes them with it)
    setStudioBusy("voice");
    setStudioError("");
    try {
      const r = await keyed("voice")<{ urls: string[] }>("/api/studio/voice", { story: story.slug, lang: narr.lang, name, voice: narr.voice });
      // Deleted or started over meanwhile: these recordings are not the new preview's.
      if (mine()) update({ narration: { lang: narr.lang, name, voice: narr.voice, urls: r.urls } });
    } catch (e) {
      if (mine()) setStudioError(e instanceof Error ? e.message : "The narrator is busy.");
    }
    setStudioBusy("");
  }

  async function composeMusic() {
    setStudioBusy("music");
    setStudioError("");
    try {
      const r = await postJson<{ url: string }>("/api/studio/music", { story: story.slug });
      update({ music: r.url });
    } catch (e) {
      setStudioError(e instanceof Error ? e.message : "The composer is busy.");
    }
    setStudioBusy("");
  }

  /**
   * Task 12: the narrator reads the movie's last line, with the name as the family spells it, in the movie's voice.
   * The same words again just replay the recording (nothing is spent).
   */
  async function hearName() {
    const c = dRef.current;
    const ready = heardNow(c);
    if (ready) {
      void audioRef.current?.play().catch(() => undefined);
      return;
    }
    const name = cleanName(c.name);
    const saying = cleanSaying(c.saying);
    const dedication = cleanDedication(dedicationOf(c));
    if (!name) return setNameError(NAME_HINT);
    if (saying === null) return setNameError("Please spell how the name sounds with letters only, like MY-uh.");
    if (!dedication) return setNameError(`Please keep the last line to one short sentence (up to ${DEDICATION_MAX} characters), without links.`);
    if (!c.id) update({}); // gives the draft its id (X-Draft): the recording belongs to this preview
    setNameError("");
    setHearing(true);
    const mine = sameAs(preview);
    try {
      const r = await keyed("voicecheck")<{ ref: string; url: string }>("/api/preview/voice-check", { name, saying, dedication, again: !!c.voiceCheck });
      if (!mine()) return; // deleted or started over meanwhile
      justRecorded.current = r.ref;
      update((cur) => ({
        voiceCheck: { ref: r.ref, url: r.url, name, saying, dedication, firstHeardAt: cur.voiceCheck?.firstHeardAt ?? Date.now(), confirmedAt: null },
      }));
      // Played once it has loaded (onCanPlay below): some phones refuse play() this long after the tap.
    } catch (e) {
      if (mine()) setNameError(e instanceof Error ? e.message : "The narrator is busy. Please try again in a minute.");
    } finally {
      setHearing(false);
    }
  }

  function confirmName() {
    const v = heardNow(dRef.current);
    if (!v) return;
    const at = Date.now();
    update({ voiceCheck: { ...v, confirmedAt: at } });
    nameConfirmedEvent(at - v.firstHeardAt);
  }

  async function checkout(withCode = "") {
    const heard = heardNow(dRef.current);
    if (!heard?.confirmedAt) {
      setPayError("Please listen to how the movie says the name first, then tap “Sounds right”.");
      return;
    }
    setPaying(true);
    setPayError("");
    // Another tab may have saved this same preview under another id: use the saved one (see checkoutDraftId).
    const storedId = checkoutDraftId(dRef.current, savedDraft(storageKey));
    if (storedId !== dRef.current.id) update({ id: storedId });
    if (!dRef.current.id) update({});
    const c = dRef.current;
    try {
      const { url } = await postJson<{ url: string }>(withCode ? "/api/credits/redeem" : "/api/checkout", {
        ...(withCode ? { code: withCode } : {}),
        // The price test (task 14): the pack price this family saw (the server checks it is one on test).
        ...(PACK_PRICE_TEST ? { packPrice: packCents } : {}),
        draftId: c.id,
        story: story.slug,
        offer: c.offer,
        childName: cleanName(c.name) ?? c.name.trim(),
        relationship: c.relationship,
        age: c.age,
        email: c.email.trim(),
        consent: c.consent,
        consentVersion: CONSENT_VERSION,
        photoRefs: c.photoRefs,
        look: c.look,
        avatarRef: c.avatar?.ref,
        // One entry per story scene, in order: "" for a scene that didn't paint (production paints it).
        sceneRefs: story.scenes.map((_, i) => {
          const s = c.scenes[i];
          return s ? s.ref : "";
        }),
        // Task 12: what the family heard and confirmed; the movie ends with this recording.
        nameCheck: { saying: heard.saying, dedication: heard.dedication, recordingRef: heard.ref },
      });
      if (withCode) {
        try {
          localStorage.removeItem("tmm:code");
        } catch {
          /* no storage */
        }
      }
      window.location.href = url;
    } catch (e) {
      // The server doesn't know this recording any more (or it says something else): listen again.
      if (e instanceof ApiError && e.code === "name_check") update({ voiceCheck: null });
      setPayError(e instanceof Error ? e.message : "Checkout failed. Please try again.");
      setPaying(false);
    }
  }

  // The trailer plays the teaser clip in place of its still; the studio cut plays a shot for every
  // scene, with the narrator (in their language, captions too) when one has been recorded.
  const narration = show === "film" ? d.narration : null;
  const frames: TrailerFrame[] = useMemo(() => {
    const teaserAt = d.scenes.findIndex(Boolean);
    return story.scenes.flatMap((sc, i) => {
      const s = d.scenes[i];
      if (!s) return [];
      if (narration) {
        const shot = d.shots[i];
        const text = narration.lang === "ru" ? (sc.ru ?? sc.caption) : sc.caption;
        return [
          {
            url: s.url,
            caption: personalize(text, narration.name),
            clip: shot?.state === "done" ? shot.url : undefined,
            voice: narration.urls[i],
          },
        ];
      }
      const shot = d.shots[i];
      const clip =
        show === "film"
          ? shot?.state === "done"
            ? shot.url
            : undefined
          : i === teaserAt && d.clip.state === "done"
            ? d.clip.url
            : undefined;
      return [{ url: s.url, caption: personalize(sc.caption, d.name.trim() || "your child"), clip }];
    });
  }, [d.scenes, d.shots, d.clip, d.name, narration, show, story.scenes]);

  const chip = (active: boolean) =>
    `min-h-11 rounded-full border-2 px-4 py-2 font-bold transition ${
      active ? "border-accent bg-accent text-white shadow-md shadow-accent/25" : "border-black/10 bg-white hover:border-accent/40"
    }`;
  const tile = (active: boolean) =>
    `flex flex-col items-start gap-1 rounded-2xl border-2 p-4 text-left transition ${
      active ? "border-accent bg-orange-50 shadow-md shadow-accent/15" : "border-black/10 bg-white hover:border-accent/40"
    }`;
  const input =
    "mt-1.5 w-full rounded-2xl border-2 border-black/10 bg-white px-4 py-3.5 text-lg outline-none transition placeholder:text-black/30 focus:border-accent";

  if (!loaded) return <div className="card skeleton mt-6 h-[28rem]" />;

  /* ---------------- Working ---------------- */
  if (d.phase === "working") {
    const secs = now && d.stageAt ? Math.max(0, (now - d.stageAt) / 1000) : 0;
    const progress =
      d.stage === "upload" ? 6 + Math.min(8, secs * 2) : d.stage === "avatar" ? 15 + 70 * (1 - Math.exp(-secs / 25)) : 88 + Math.min(10, secs);
    const tips = [
      `Every scene is painted just for ${childName}.`,
      `In the full movie, the narrator says ${childName}'s name.`,
      "Tip: the trailer at the end can be saved and shared.",
      "Almost like magic, but with more paint. 🎨",
    ];
    const stages = [
      { key: "upload", label: "Uploading photos" },
      { key: "avatar", label: `Creating ${childName}'s character` },
      { key: "scenes", label: "Painting the movie scenes" },
    ];
    const at = stages.findIndex((s) => s.key === d.stage);
    const thumb = photos[0]?.url;
    return (
      <div className="card mt-6 overflow-hidden p-7 text-center sm:p-10" aria-live="polite">
        <div className="relative mx-auto h-36 w-36">
          <div className="absolute inset-0 animate-spin-slow rounded-full bg-[conic-gradient(var(--accent),var(--accent-2),#8b5cf6,var(--accent))]" />
          <div className="absolute inset-[6px] grid place-items-center overflow-hidden rounded-full bg-white text-6xl">
            {thumb ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb} alt="" className="h-full w-full object-cover" />
            ) : (
              story.cover
            )}
          </div>
          <span className="absolute -top-1 -right-1 animate-twinkle text-3xl">✨</span>
        </div>
        <h2 className="mt-6 font-display text-2xl font-bold sm:text-3xl">{stages[at]?.label}…</h2>
        <p className="mt-2 min-h-12 text-muted">{tips[Math.floor(secs / 5) % tips.length]}</p>
        <div className="mx-auto mt-4 h-2.5 max-w-sm overflow-hidden rounded-full bg-orange-100">
          <div
            className="h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-1000"
            style={{ width: `${progress}%` }}
          />
        </div>
        <ol className="mx-auto mt-6 max-w-xs space-y-2 text-left">
          {stages.map((s, i) => (
            <li key={s.key} className={`flex items-center gap-3 font-bold ${i > at ? "text-black/30" : ""}`}>
              <span className="grid h-6 w-6 place-items-center">
                {i < at ? "✅" : i === at ? <span className="h-5 w-5 animate-spin rounded-full border-[3px] border-accent/25 border-t-accent" /> : "○"}
              </span>
              {s.label}
            </li>
          ))}
        </ol>
        <p className="mt-6 text-sm text-muted">Usually 1–2 minutes. You can leave this page and come back: we&apos;ll keep your place.</p>
      </div>
    );
  }

  /* ---------------- Error ---------------- */
  if (d.phase === "error") {
    return (
      <div className="card mt-6 p-8 text-center sm:p-10">
        <p className="text-6xl">🙈</p>
        <h2 className="mt-3 font-display text-2xl font-bold">Oops, the studio hit a snag</h2>
        <p className="mx-auto mt-2 max-w-md text-muted">{d.error}</p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
          <button onClick={retry} className="btn btn-primary">
            Try again
          </button>
          <button onClick={startOver} className="btn btn-ghost">
            Use different photos
          </button>
        </div>
      </div>
    );
  }

  /* ---------------- Reveal ---------------- */
  if (d.phase === "reveal") {
    const settled = d.scenes.filter((s) => s !== null).length;
    const allSettled = settled === d.scenes.length;
    // Task 12: the movie's last line, heard in the narrator's voice and confirmed before checkout.
    const heard = heardNow(d);
    const nameConfirmed = !!heard?.confirmedAt;
    const nameCard = (
      <div className="mt-5 rounded-2xl border-2 border-black/10 bg-white p-4 sm:p-5" data-testid="name-check">
        <p className="text-lg font-extrabold">🔊 Hear how the movie says {childName}</p>
        <p className="mt-1 text-sm text-muted">The movie ends with this line, read by its narrator. Listen before you order, so the name sounds just right.</p>
        <label className="mt-3 block">
          <span className="text-sm font-bold text-muted">The movie&apos;s last line</span>
          <textarea
            className={`${input} resize-none`}
            rows={3}
            value={dedicationOf(d)}
            maxLength={DEDICATION_MAX}
            autoComplete="off"
            onChange={(e) => update({ dedication: e.target.value })}
          />
        </label>
        <label className="mt-3 block">
          <span className="text-sm font-bold text-muted">How do we say {childName}? (optional)</span>
          <input
            ref={sayingRef}
            className={input}
            placeholder="Maya → MY-uh"
            value={d.saying}
            maxLength={SAYING_MAX}
            autoComplete="off"
            onChange={(e) => update({ saying: e.target.value })}
          />
        </label>
        <p className="mt-1.5 text-xs text-muted">Spell it the way it sounds. On screen, the name stays as you typed it.</p>
        {nameError && <p className="mt-3 rounded-2xl bg-amber-50 p-3 text-sm font-bold text-amber-900">{nameError}</p>}
        <button type="button" onClick={() => void hearName()} disabled={hearing} className="btn btn-ghost mt-3 w-full">
          {hearing ? "The narrator is recording…" : heard ? "▶ Play it again" : `▶ Hear ${childName}'s name`}
        </button>
        {heard && (
          <audio
            ref={audioRef}
            key={heard.ref}
            src={heard.url}
            controls
            preload="auto"
            className="mt-3 w-full"
            onCanPlay={(e) => {
              // A fresh recording plays once on its own (the family just asked for it); a restored one waits.
              if (justRecorded.current !== heard.ref) return;
              justRecorded.current = "";
              void e.currentTarget.play().catch(() => undefined);
            }}
          />
        )}
        {heard && !heard.confirmedAt && (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <button type="button" onClick={confirmName} className="btn btn-primary">
              ✓ Sounds right
            </button>
            <button type="button" onClick={() => sayingRef.current?.focus()} className="btn btn-ghost">
              Change how it&apos;s said
            </button>
          </div>
        )}
        {nameConfirmed && <p className="mt-3 font-bold text-emerald-700">✓ Sounds right. The movie will say it just like this.</p>}
      </div>
    );
    const trailerReady = allSettled && frames.length > 0;
    const firstDone = d.scenes.some(Boolean);
    const painted = d.scenes.filter(Boolean).length;
    const shotsDone = d.shots.filter((x) => x.state === "done").length;
    const shotsBusy = d.shots.some((x) => x.state === "working");
    const showStudio = studio || d.shots.some((x) => x.state !== "idle");
    const shotsFailed = d.shots.filter((x) => x.state === "failed");
    // The frames test's short preview (task 11): the first scenes, then the story stops on a question.
    const shown = studio ? story.scenes.length : previewSceneCount(d.frames?.variant, story.scenes.length);
    const hidden = story.scenes.length - shown;
    return (
      <div className="mt-6 space-y-6 pb-24 sm:pb-0">
        {notice && <p className="animate-pop rounded-2xl bg-emerald-50 p-4 font-bold text-emerald-800">💚 {notice}</p>}

        <section className="card overflow-hidden">
          <div className={`relative bg-gradient-to-br ${story.theme} px-5 pt-7 pb-8 text-center text-white`}>
            {story.sparkles.map((e, j) => (
              <span
                key={j}
                aria-hidden
                className="absolute hidden animate-twinkle text-xl sm:block"
                style={{ left: `${[6, 88, 10, 84][j]}%`, top: `${[12, 10, 78, 74][j]}%`, animationDelay: `${j * 0.5}s` }}
              >
                {e}
              </span>
            ))}
            <p className="text-xs font-extrabold tracking-[0.2em] text-white/80 uppercase">Meet the hero</p>
            <h2 className="mt-1 font-display text-3xl font-bold sm:text-4xl">🎉 {childName} is ready for adventure!</h2>
            {d.avatar && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={d.avatar.url}
                alt={`${childName} as the hero of the movie`}
                className="mx-auto mt-5 h-72 animate-pop rounded-3xl object-cover shadow-2xl ring-4 ring-white/80 sm:h-80"
              />
            )}
          </div>
          <div className="grid gap-3 p-5 sm:grid-cols-2">
            <button onClick={() => setShow("trailer")} disabled={!trailerReady} className="btn btn-primary text-lg">
              {trailerReady ? `▶ Watch ${childName}'s trailer` : `🎨 Painting scenes… ${settled}/${d.scenes.length}`}
            </button>
            <a href="#order" className="btn btn-ghost text-lg">
              Get the full movie
            </a>
            {!!d.trailers?.length && (
              <p className="text-sm text-muted sm:col-span-2">
                Your trailer video{d.trailers.length > 1 ? "s" : ""}:{" "}
                {d.trailers.map((u, i) => (
                  <a key={u} href={u} target="_blank" rel="noopener" className="mr-2 font-bold text-accent underline">
                    {d.trailers!.length > 1 ? `video ${i + 1}` : "open"}
                  </a>
                ))}
              </p>
            )}
          </div>
        </section>

        <section>
          <h3 className="font-display text-2xl font-bold">Scenes from {childName}&apos;s movie</h3>
          <div className="mt-4 space-y-5">
            {story.scenes.slice(0, shown).map((scene, i) => {
              const s = d.scenes[i];
              return (
                <figure key={scene.key} className="card animate-rise overflow-hidden" style={{ animationDelay: `${i * 70}ms` }}>
                  <div className="relative aspect-[21/9] bg-orange-50">
                    {s ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={s.url} alt={`Scene ${i + 1} starring ${childName}`} className="h-full w-full animate-pop object-cover" />
                    ) : s === false || s === undefined ? (
                      <div className="grid h-full place-items-center p-4 text-center font-bold text-muted">
                        🎨 This scene will be painted for the full movie
                      </div>
                    ) : (
                      <div className="skeleton grid h-full place-items-center text-sm font-bold text-muted">Painting scene {i + 1}…</div>
                    )}
                    <span className="absolute top-2.5 left-2.5 rounded-full bg-black/55 px-2.5 py-0.5 text-xs font-bold text-white backdrop-blur">
                      Scene {i + 1}
                    </span>
                    {s && d.retakes < FREE_RETAKES && (
                      <button
                        type="button"
                        onClick={() => retakeScene(i)}
                        className="absolute right-2.5 bottom-2.5 rounded-full bg-white/90 px-3 py-1 text-xs font-extrabold shadow backdrop-blur transition hover:bg-white"
                      >
                        ↻ Not like {childName}? Repaint
                      </button>
                    )}
                  </div>
                  <figcaption className="p-4 text-lg leading-snug">{personalize(scene.caption, childName)}</figcaption>
                </figure>
              );
            })}
            {hidden > 0 && (
              <figure
                data-testid="cliffhanger"
                className={`card relative animate-rise overflow-hidden bg-gradient-to-br ${story.theme} p-6 text-center text-white sm:p-8`}
                style={{ animationDelay: `${shown * 70}ms` }}
              >
                <p className="text-xs font-extrabold tracking-[0.2em] text-white/80 uppercase">To be continued…</p>
                <h4 className="mt-2 font-display text-2xl leading-tight font-bold sm:text-3xl">{personalize(story.question, childName)}</h4>
                <div className="mt-5 flex justify-center gap-2" aria-hidden>
                  {story.scenes.slice(shown).map((scene, j) => (
                    <div
                      key={scene.key}
                      className="flex aspect-[3/4] w-16 flex-col items-center justify-center gap-1 rounded-2xl bg-white/15 ring-1 ring-white/30 backdrop-blur sm:w-20"
                    >
                      <span className="text-xl">🔒</span>
                      <span className="text-xs font-bold text-white/85">Scene {shown + j + 1}</span>
                    </div>
                  ))}
                </div>
                <figcaption className="mx-auto mt-5 max-w-md text-white/90">
                  The answer is in {childName}&apos;s full movie: {hidden} more {hidden === 1 ? "scene" : "scenes"}, painted just for{" "}
                  {childName}, with the narrator saying {childName}&apos;s name.
                </figcaption>
                <a href="#order" className="btn mt-5 bg-white text-base text-foreground shadow-lg hover:bg-white/90 sm:text-lg">
                  Find out in the full movie
                </a>
              </figure>
            )}
          </div>
        </section>

        {firstDone && (
          <section className="card p-5 sm:p-6">
            <div className="flex items-start gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-violet-50 text-2xl">🎥</span>
              <div>
                <h3 className="font-display text-xl font-bold">Bring {childName} to life</h3>
                <p className="text-muted">Our AI animator turns the first scene into a 5-second moving clip.</p>
              </div>
            </div>
            {d.clip.state === "idle" && (
              <button onClick={makeClip} className="btn btn-ghost mt-4 w-full border-accent text-accent">
                ✨ Animate the first scene
              </button>
            )}
            {d.clip.state === "working" && (
              <div className="skeleton mt-4 grid aspect-video place-items-center rounded-2xl text-center font-bold text-muted">
                Animating {childName}… 1–3 minutes.
                <br />
                Watch the trailer meanwhile!
              </div>
            )}
            {d.clip.state === "done" && d.clip.url && (
              <video src={d.clip.url} controls autoPlay muted loop playsInline className="mt-4 w-full rounded-2xl" />
            )}
            {d.clip.state === "failed" && (
              <div className="mt-4 rounded-2xl bg-amber-50 p-4 text-amber-900">
                <p className="font-bold">{d.clip.error ?? "The clip couldn't be made this time."}</p>
                <button onClick={makeClip} className="mt-2 font-bold underline">
                  Try again
                </button>
              </div>
            )}
          </section>
        )}

        {showStudio && firstDone && (
          <section className="card p-5 sm:p-6">
            <div className="flex items-start gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-orange-50 text-2xl">🎬</span>
              <div>
                <h3 className="font-display text-xl font-bold">Studio: {childName}&apos;s whole movie</h3>
                <p className="text-muted">
                  Every scene becomes a 10-second animated shot, then they play as one movie with titles and music.
                </p>
              </div>
            </div>
            <div className="mt-5 grid gap-3 rounded-2xl bg-black/[0.03] p-4">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-bold">📷 Photos</span>
                <span className="text-sm text-muted">{d.photoRefs.length} in use</span>
                <button
                  type="button"
                  onClick={() => setNewPhotos((v) => !v)}
                  disabled={!!studioBusy}
                  className="text-sm font-bold text-accent underline disabled:opacity-40"
                >
                  {newPhotos ? "Cancel" : "Use new photos"}
                </button>
              </div>
              {newPhotos && (
                <div className="space-y-3 rounded-2xl bg-white p-3">
                  <PhotoSlots
                    photos={photos}
                    name={childName}
                    preparing={preparing}
                    open
                    onAdd={(f, slot, replace) => void addPhotos(f, slot, replace)}
                    onRemove={removePhoto}
                    onCrop={setCropping}
                  />
                  {cropDialog}
                  {formError && <p className="text-sm font-bold text-red-700">{formError}</p>}
                  <button onClick={swapPhotos} disabled={!!studioBusy || !photos.length} className="btn btn-primary w-full">
                    {studioBusy === "portrait" ? "Uploading and painting…" : "Use these photos · paint 4 portraits ($0.16)"}
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-bold">🧒 Age</span>
                <select
                  value={d.age ?? ""}
                  onChange={(e) => update({ age: e.target.value ? Number(e.target.value) : null })}
                  aria-label={`${childName}'s age`}
                  className="min-h-11 rounded-xl border-2 border-black/10 bg-white px-2"
                >
                  <option value="">Not set</option>
                  {AGES.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label === "Under 1" ? label : `${label} years`}
                    </option>
                  ))}
                </select>
                <button onClick={makePortraits} disabled={!!studioBusy || !d.photoRefs.length} className="btn btn-ghost">
                  {studioBusy === "portrait" ? "Painting 4 portraits…" : "New portrait · 4 variants ($0.16)"}
                </button>
              </div>
              {d.portraits.length > 0 && (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm text-muted">Tap the most alike portrait, then repaint the scenes so they use it.</p>
                    <button
                      type="button"
                      onClick={() => story.scenes.forEach((_, i) => void repaintScene(i))}
                      disabled={d.scenes.some((x) => x === null)}
                      className="text-sm font-bold text-accent underline disabled:opacity-40"
                    >
                      🎨 Repaint all {story.scenes.length} scenes (${(story.scenes.length * 0.04).toFixed(2)})
                    </button>
                  </div>
                  <div className="mt-2 grid grid-cols-4 gap-2">
                    {d.portraits.map((p, i) => (
                      <button
                        key={i}
                        type="button"
                        disabled={!p}
                        onClick={() => p && update({ avatar: p })}
                        aria-label={`Use portrait ${i + 1}`}
                        className={`relative aspect-[3/4] overflow-hidden rounded-xl bg-orange-50 ring-4 transition ${
                          p && d.avatar?.ref === p.ref ? "ring-accent" : "ring-transparent"
                        }`}
                      >
                        {p ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.url} alt="" className="h-full w-full object-cover" />
                        ) : p === false ? (
                          <span className="text-sm text-muted">failed</span>
                        ) : (
                          <span className="skeleton block h-full w-full" />
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {story.scenes.map((sc, i) => {
                const s = d.scenes[i];
                const shot = d.shots[i];
                const st = shot?.state ?? "idle";
                return (
                  <div key={sc.key} className="overflow-hidden rounded-xl bg-orange-50">
                    <div className="relative aspect-[21/9]">
                      {st === "done" && shot?.url ? (
                        <video src={shot.url} muted loop playsInline autoPlay preload="metadata" className="h-full w-full object-cover" />
                      ) : s ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={s.url} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <span className={`grid h-full place-items-center text-xs font-bold text-muted ${s === null ? "skeleton" : ""}`}>
                          {s === null ? "Painting…" : "Failed"}
                        </span>
                      )}
                      <span className="absolute top-1.5 left-1.5 rounded-full bg-black/55 px-2 py-0.5 text-[11px] font-bold text-white">
                        {i + 1}
                        {s && typeof d.faces[i] === "number" && (
                          <span className={d.faces[i]! < 6 ? "text-red-300" : ""} title="Face match with the photos, 0–10">
                            {" "}
                            · 👤 {d.faces[i]}
                          </span>
                        )}
                      </span>
                      <span className="absolute top-1.5 right-1.5 text-sm" aria-label={`Scene ${i + 1}: ${st}`}>
                        {st === "done" ? (
                          "✅"
                        ) : st === "working" ? (
                          <span className="block h-5 w-5 animate-spin rounded-full border-[3px] border-white/50 border-t-accent" />
                        ) : st === "failed" ? (
                          "⚠️"
                        ) : (
                          ""
                        )}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 text-xs font-bold">
                      <button
                        type="button"
                        onClick={() => void repaintScene(i)}
                        disabled={s === null || st === "working"}
                        className="py-2 hover:bg-orange-100 disabled:opacity-40"
                      >
                        🎨 Repaint
                      </button>
                      <button
                        type="button"
                        onClick={() => reshoot(i)}
                        disabled={!s || st === "working"}
                        className="py-2 hover:bg-orange-100 disabled:opacity-40"
                      >
                        {st === "done" ? "↻ Re-animate" : "🎬 Animate"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-center text-xs text-muted">
              Repaint a picture $0.04 · animate 10 s $0.42. Check the pictures first, then animate only the good ones.
            </p>
            {shotsBusy && (
              <p className="mt-3 text-center font-bold text-muted">
                Animating… {shotsDone}/{painted} ready. Each shot takes 2–6 minutes, all at the same time.
              </p>
            )}
            {!shotsBusy && shotsFailed.length > 0 && (
              <p className="mt-3 rounded-2xl bg-amber-50 p-3 text-center text-sm font-bold text-amber-900">
                {shotsFailed.length} of {painted} shots didn&apos;t work: {shotsFailed[0].error ?? "the studio had a hiccup"}
              </p>
            )}
            <div className="mt-5 grid gap-3 rounded-2xl bg-black/[0.03] p-4 sm:grid-cols-[auto_1fr_auto_auto] sm:items-center">
              <span className="font-bold">🎙️ Narrator</span>
              <input
                value={narr.name}
                onChange={(e) => setNarr({ ...narr, name: e.target.value })}
                placeholder={`Name to say: ${d.name.trim() || "Timothy"}`}
                aria-label="Name the narrator says"
                className="min-h-11 rounded-xl border-2 border-black/10 bg-white px-3"
              />
              <select
                value={narr.lang}
                onChange={(e) => setNarr({ ...narr, lang: e.target.value as Lang })}
                aria-label="Narration language"
                className="min-h-11 rounded-xl border-2 border-black/10 bg-white px-2"
              >
                <option value="en">English</option>
                <option value="ru">Русский</option>
              </select>
              <select
                value={narr.voice}
                onChange={(e) => setNarr({ ...narr, voice: e.target.value })}
                aria-label="Narrator voice"
                className="min-h-11 rounded-xl border-2 border-black/10 bg-white px-2"
              >
                {VOICES.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <button onClick={narrate} disabled={!!studioBusy} className="btn btn-ghost sm:col-span-4">
                {studioBusy === "voice"
                  ? "Recording the narrator…"
                  : d.narration
                    ? `✓ Narrated by ${d.narration.voice} (${d.narration.lang === "ru" ? "Русский" : "English"}, “${d.narration.name}”) · record again`
                    : "🎙️ Record the narration"}
              </button>
              {story.music && (
                <div className="flex flex-wrap items-center gap-3 sm:col-span-4">
                  <span className="font-bold">🎵 Music</span>
                  {story.music.url || d.music ? (
                    <span className="text-sm text-muted">✓ The story&apos;s soundtrack is ready</span>
                  ) : (
                    <button onClick={composeMusic} disabled={!!studioBusy} className="btn btn-ghost">
                      {studioBusy === "music" ? "Composing… about a minute" : "Compose the soundtrack (once per story)"}
                    </button>
                  )}
                </div>
              )}
              {studioError && <p className="text-sm font-bold text-amber-900 sm:col-span-4">{studioError}</p>}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {!shotsBusy && shotsDone < painted && (
                <button onClick={makeFilm} className="btn btn-ghost border-accent text-accent">
                  ✨ {shotsDone ? `Animate the other ${painted - shotsDone} scenes` : `Animate all ${painted} scenes`}
                </button>
              )}
              {shotsDone > 0 && !shotsBusy && (
                <button onClick={() => setShow("film")} className="btn btn-primary">
                  ▶ Watch {childName}&apos;s movie
                </button>
              )}
            </div>
          </section>
        )}

        {allSettled && (
          <div className="flex flex-col items-center gap-2 text-center">
            {d.tries < MAX_TRIES && (
              <button onClick={regenerate} className="font-bold text-accent underline">
                Not quite {childName}? Paint another version ({MAX_TRIES - d.tries} left)
              </button>
            )}
            <button onClick={startOver} className="text-sm font-bold text-muted underline">
              Start over with different photos
            </button>
            <button onClick={deletePreview} className="text-xs text-muted underline">
              Delete my photos and this preview
            </button>
          </div>
        )}

        <section id="order" className="card scroll-mt-24 p-6 sm:p-8">
          <h3 className="font-display text-2xl font-bold sm:text-3xl">Get {childName}&apos;s full movie</h3>
          {!salesOpen && (
            <p className="mt-3 rounded-2xl bg-amber-50 p-4 font-bold text-amber-900">
              🎟️ Ordering isn&apos;t open yet. Your free preview is saved on this device, and nothing will be charged.
            </p>
          )}
          <ul className="mt-3 grid gap-1.5 text-muted sm:grid-cols-2">
            {MOVIE_POINTS.map((p) => (
              <li key={p}>{p.replace("your child's", `${childName}'s`)}</li>
            ))}
          </ul>
          <div className={`mt-5 grid gap-3 ${OFFERS_ON_SALE.length > 1 ? "sm:grid-cols-2" : ""}`}>
            {OFFERS_ON_SALE.map((k) => (
              <label
                key={k}
                className={`relative cursor-pointer rounded-2xl border-2 p-4 transition ${
                  d.offer === k ? "border-accent bg-orange-50 shadow-md shadow-accent/15" : "border-black/10"
                }`}
              >
                <input type="radio" name="offer" className="sr-only" checked={d.offer === k} onChange={() => update({ offer: k })} />
                {k === "pack3" && (
                  <span className="absolute -top-2.5 right-3 rounded-full bg-gradient-to-r from-accent to-accent-2 px-2.5 py-0.5 text-xs font-extrabold text-white">
                    BEST VALUE
                  </span>
                )}
                <span className="flex items-center justify-between">
                  <span className="text-lg font-extrabold">{k === "pack3" ? "3-movie pack" : "One movie"}</span>
                  <span
                    className={`grid h-6 w-6 place-items-center rounded-full border-2 ${d.offer === k ? "border-accent bg-accent text-xs text-white" : "border-black/20"}`}
                  >
                    {d.offer === k ? "✓" : ""}
                  </span>
                </span>
                <span className="mt-1 block font-display text-3xl font-bold">
                  {usd(priceFor(k))} <span className="text-base font-extrabold text-muted">once</span>
                </span>
                <span className="text-sm text-muted">
                  {k === "pack3" ? `${perMovie("pack3", packCents)} per movie · pick 2 more stories later` : `${story.title} starring ${childName}`}
                </span>
              </label>
            ))}
          </div>
          {salesOpen && nameCard}
          {salesOpen && (
            <p className="mt-4 text-sm text-muted">
              One-time payment of <strong className="text-foreground">{usd(priceFor(d.offer))}</strong>, no subscription. Your
              movie is due by{" "}
              <strong className="text-foreground">
                <DueBy hours={MOVIE.deliveryHours} />
              </strong>
              . If you&apos;re unhappy, reply within {MOVIE.refundDays} days of delivery with your order number: we can fix it or
              refund you in full to your original payment method, whichever you prefer. If we can&apos;t deliver, you get a full
              refund. Your statutory rights are unaffected.
            </p>
          )}
          {payError && <p className="mt-4 rounded-2xl bg-amber-50 p-4 font-bold text-amber-900">{payError}</p>}
          {salesOpen ? (
            <button onClick={() => void checkout()} disabled={paying || !allSettled || !nameConfirmed} className="btn btn-primary mt-5 w-full text-lg">
              {!allSettled
                ? `Finishing the preview… (${settled}/${d.scenes.length})`
                : !nameConfirmed
                  ? `Hear ${childName}'s name first ↑`
                  : paying
                    ? "Opening secure checkout…"
                    : `Secure checkout · ${usd(priceFor(d.offer))} →`}
            </button>
          ) : (
            <button disabled className="btn btn-primary mt-5 w-full text-lg">
              Ordering opens soon
            </button>
          )}
          {salesOpen && (
            <p className="mt-3 text-center text-sm text-muted">🔒 Secure payment by Stripe · 💛 Love it or your money back</p>
          )}
          {salesOpen &&
            (codeOpen ? (
              <div className="mt-4 rounded-2xl bg-orange-50 p-4" data-testid="code-box">
                <label className="block text-sm font-bold" htmlFor="movie-code">
                  Gift or pack code
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="movie-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value.toUpperCase())}
                    placeholder="GIFT-XXXX-XXXX-XXXX"
                    autoComplete="off"
                    spellCheck={false}
                    className="min-w-0 flex-1 rounded-xl border-2 border-black/10 bg-white px-3 py-2 font-mono tracking-wide"
                  />
                  <button
                    onClick={() => void checkout(code.trim())}
                    disabled={paying || !allSettled || !nameConfirmed || code.trim().length < 10}
                    className="btn btn-primary px-4"
                  >
                    Use code
                  </button>
                </div>
                <p className="mt-2 text-xs text-muted">One code pays for this movie. Nothing is charged to a card.</p>
              </div>
            ) : (
              <button onClick={() => setCodeOpen(true)} className="mt-3 block w-full text-center text-sm font-bold text-accent underline">
                Have a gift or pack code?
              </button>
            ))}
        </section>

        <div className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-black/5 bg-white/90 px-4 pt-3 backdrop-blur-md sm:hidden">
          <div className="flex gap-2">
            <button onClick={() => setShow("trailer")} disabled={!trailerReady} className="btn btn-ghost flex-1 px-3">
              ▶ Trailer
            </button>
            <a href="#order" className="btn btn-primary flex-[2] px-3">
              {salesOpen ? `Get the movie · ${usd(OFFERS.single.priceCents)}` : "Full movie: opening soon"}
            </a>
          </div>
        </div>

        {show && (
          <Trailer
            brand={BRAND}
            storyTitle={narration?.lang === "ru" ? (story.titleRu ?? story.title) : story.title}
            childName={narration?.name ?? childName}
            avatarUrl={d.avatar?.url}
            frames={frames}
            film={show === "film"}
            question={show === "trailer" && hidden > 0 ? personalize(story.question, childName) : undefined}
            music={story.music?.url || d.music || undefined}
            lang={narration?.lang ?? "en"}
            onExport={show === "trailer" ? exportTrailer : undefined}
            onClose={() => setShow("")}
          />
        )}
      </div>
    );
  }

  /* ---------------- Form ---------------- */
  return (
    <form onSubmit={next} noValidate className="card mt-6 p-6 sm:p-8">
      <div className="flex items-center justify-between text-sm font-bold text-muted">
        <span>
          Step {d.step} of {STEP_TITLES.length} · {STEP_TITLES[d.step - 1]}
        </span>
        <span>Free preview</span>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-1.5" aria-hidden>
        {[1, 2, 3].map((i) => (
          <span key={i} className={`h-1.5 rounded-full transition-colors ${i <= d.step ? "bg-gradient-to-r from-accent to-accent-2" : "bg-black/10"}`} />
        ))}
      </div>

      {d.step === 1 && (
        <div key="s1" className="mt-6 animate-rise space-y-6">
          <h2 className="font-display text-2xl font-bold sm:text-3xl">Who&apos;s the star of the movie?</h2>
          <label className="block">
            <span className="text-sm font-bold text-muted">Child&apos;s first name</span>
            <input
              className={input}
              placeholder="e.g. Timothy"
              value={d.name}
              maxLength={30}
              autoComplete="off"
              autoCapitalize="words"
              enterKeyHint="next"
              onChange={(e) => update({ name: e.target.value })}
            />
          </label>
          {/* Task 12: an unusual name gets a spelling for the narrator; captions keep the name as typed. */}
          <details className="-mt-3 text-sm" open={!!d.saying}>
            <summary className="cursor-pointer font-bold text-accent">Unusual name? Tell us how to say it</summary>
            <label className="mt-2 block">
              <span className="text-muted">Spell {d.name.trim() ? `${d.name.trim()}` : "it"} the way it sounds (optional)</span>
              <input
                className={input}
                placeholder="Maya → MY-uh"
                value={d.saying}
                maxLength={SAYING_MAX}
                autoComplete="off"
                onChange={(e) => update({ saying: e.target.value })}
              />
            </label>
            <p className="mt-1.5 text-xs text-muted">You&apos;ll hear the narrator say it before you order. On screen, the name stays as you typed it.</p>
          </details>
          <div>
            <p className="mb-2 font-bold">How old is {d.name.trim() || "your child"}?</p>
            <div className="flex flex-wrap gap-2">
              {AGES.map(([v, label]) => (
                <button key={v} type="button" className={chip(d.age === v)} onClick={() => update({ age: v })}>
                  {label}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">So the movie shows them at their real age, not older.</p>
          </div>
          <div>
            <p className="mb-2 font-bold">You are {d.name.trim() ? `${d.name.trim()}'s` : "their"}…</p>
            <div className="flex flex-wrap gap-2">
              {RELATIONSHIPS.map((r) => (
                <button key={r} type="button" className={chip(d.relationship === r)} onClick={() => update({ relationship: r })}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {d.step === 2 && (
        <div key="s2" className="mt-6 animate-rise space-y-5">
          <div>
            <h2 className="font-display text-2xl font-bold sm:text-3xl">Add a photo of {childName}</h2>
            <p className="mt-1 text-muted">A clear photo makes a movie that really looks like {childName}. It stays on this device until you create the preview.</p>
          </div>
          <PhotoSlots
            photos={photos}
            name={childName}
            preparing={preparing}
            onAdd={(f, slot, replace) => void addPhotos(f, slot, replace)}
            onRemove={removePhoto}
            onCrop={setCropping}
          />
          {!photos.length && d.photoRefs.length > 0 && (
            <p className="rounded-2xl bg-emerald-50 p-3 text-sm font-bold text-emerald-800">
              ✓ {d.photoRefs.length} photo{d.photoRefs.length > 1 ? "s" : ""} already uploaded. Add new ones to replace them.
            </p>
          )}

          <div>
            <p className="mb-2 font-bold">How should {childName} look in the movie?</p>
            <div className="grid grid-cols-2 gap-3">
              {LOOKS.map((l) => (
                <button key={l.key} type="button" className={tile(d.look === l.key)} onClick={() => update({ look: l.key })}>
                  <span className="text-2xl">{l.icon}</span>
                  <span className="font-extrabold">{l.title}</span>
                  <span className="text-xs text-muted">{l.text}</span>
                </button>
              ))}
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-2xl border-2 border-black/10 p-4">
            <input
              type="checkbox"
              className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--accent)]"
              checked={d.consent}
              onChange={(e) => update({ consent: e.target.checked })}
            />
            <span className="text-sm">{consentText(childName)}</span>
          </label>
          <p className="text-sm text-muted">
            🔒 Used only for this movie, never sold or used to train AI. Deleted automatically within 31 days, or right away from the preview page.{" "}
            <Link href="/privacy" className="underline">
              Privacy
            </Link>
          </p>
        </div>
      )}

      {d.step === 3 && (
        <div key="s3" className="mt-6 animate-rise space-y-5">
          <h2 className="font-display text-2xl font-bold sm:text-3xl">Last step! Your email</h2>
          <label className="block">
            <span className="text-sm font-bold text-muted">Your email</span>
            <input
              className={input}
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              enterKeyHint="go"
              placeholder="you@example.com"
              value={d.email}
              onChange={(e) => update({ email: e.target.value })}
            />
          </label>
          <div className="rounded-2xl bg-gradient-to-br from-orange-50 to-pink-50 p-4">
            <p className="font-extrabold">
              {story.cover} {story.title}
            </p>
            <p className="mt-1 text-sm text-muted">
              Starring <strong className="text-foreground">{childName}</strong> ·{" "}
              {photos.length || d.photoRefs.length} photo{(photos.length || d.photoRefs.length) === 1 ? "" : "s"} ·{" "}
              {d.look === "real" ? "Real-life look" : "Animated look"}
            </p>
          </div>
          <p className="text-xs text-muted">
            The preview is free and appears right here. We use your email only for your order and your movie, never for ads.
            By continuing you agree to our{" "}
            <Link href="/terms" className="underline">
              Terms
            </Link>{" "}
            and{" "}
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>
            .
          </p>
        </div>
      )}

      {notice && <p className="mt-5 animate-pop rounded-2xl bg-emerald-50 p-4 font-bold text-emerald-800">💚 {notice}</p>}
      {formError && (
        <p role="alert" className="mt-5 animate-pop rounded-2xl bg-red-50 p-3 font-bold text-red-700">
          {formError}
        </p>
      )}

      <div className="pb-safe sticky bottom-0 -mx-6 mt-6 flex gap-3 border-t border-black/5 bg-white/95 px-6 pt-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
        {d.step > 1 && (
          <button
            type="button"
            onClick={() => {
              setFormError("");
              update({ step: d.step - 1 });
            }}
            className="btn btn-ghost px-5"
          >
            ←
          </button>
        )}
        <button type="submit" className="btn btn-primary flex-1 text-lg">
          {d.step === 3 ? `Create ${d.name.trim() ? `${d.name.trim()}'s` : "the"} free preview ✨` : "Continue →"}
        </button>
      </div>
      {cropDialog}
    </form>
  );
}
