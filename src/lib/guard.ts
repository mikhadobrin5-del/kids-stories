import "server-only";
import { deploymentMode, trackSpend } from "@/lib/analytics";
import { type Pot, notSubmitted, release, reserve } from "@/lib/budget";
import { isStudio } from "@/lib/studio";

// Lightweight abuse protection for the endpoints that spend money (AI generations).
// - Same-origin check: browsers always send Origin on POST, so other sites can't drive our API.
// - Per-IP fixed-window limits, kept in memory. On Vercel (Fluid compute) instances are reused,
//   so this stops casual hammering; a shared store (Upstash/Redis) + Turnstile is the next step.

type Bucket = { count: number; reset: number };
const buckets = new Map<string, Bucket>();
const HOUR = 60 * 60 * 1000;

export const LIMITS = {
  upload: 20,
  events: 120, // the browser's anonymous photo-step events (task 10)
  avatar: 10,
  portraits: 6, // studio: 4 portrait variants per call
  repaint: 30, // studio: repaint one scene
  scenes: 10,
  clip: 4,
  film: 16, // 10-second shots for the studio cut (6 scenes, plus re-animating the ones that drift)
  voice: 12, // narration for a studio cut (one call narrates every scene)
  voicecheck: 20, // the family hears the name and the dedication before paying (task 12)
  trailer: 6, // the free trailer as a video file, made on our server (task 13); looking at its status is not counted
  music: 3, // composing a story's soundtrack (done once per story, then pinned in stories.ts)
  sample: 6, // studio: composing a finished movie for the site's sample (and checking on it)
  check: 80, // face check of a painted scene (a preview checks 5–6, plus retakes)
  checkout: 30,
  studioLogin: 10, // guesses at the studio key
  api: 300, // every paid endpoint, checked before the request body is even read
  worker: 600, // production worker nudges (fal webhooks, the daily cron): about 15 per order
} as const;

function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  return fwd?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "local";
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // non-browser or same-origin GET; limits still apply
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function take(key: string, max: number): boolean {
  const now = Date.now();
  if (buckets.size > 5000) for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
  const b = buckets.get(key);
  if (!b || b.reset < now) {
    buckets.set(key, { count: 1, reset: now + HOUR });
    return true;
  }
  if (b.count >= max) return false;
  b.count++;
  return true;
}

/** Returns an error Response when the request should be refused, otherwise null. */
export function guard(request: Request, action: keyof typeof LIMITS): Response | null {
  if (!sameOrigin(request)) return Response.json({ error: "Not allowed." }, { status: 403 });
  if (!take(`${action}:${clientIp(request)}`, LIMITS[action])) {
    return Response.json(
      { error: "You've made a lot of previews in a short time. Please take a little break and try again later." },
      { status: 429 },
    );
  }
  return null;
}

export type Ticket = {
  refused: null;
  /** Gives back `cents` (default: everything) for work that certainly never reached fal. */
  giveBack: (cents?: number) => Promise<void>;
  /**
   * Submits several paid jobs, each costing `unitCents`. Jobs fal accepted keep their money; jobs fal refused with an
   * HTTP error give theirs back; jobs whose fate is unknown (network error) keep it, to stay under the ceiling.
   */
  settle: <T>(unitCents: number, jobs: Promise<T>[]) => Promise<{ ok: T[]; failed: unknown[]; each: (T | null)[] }>;
};
export type Admission = { refused: Response } | Ticket;

const OVER: Record<Pot, string> = {
  free: "We've made all of today's free previews. Please come back tomorrow: everything you entered is saved on this device.",
  studio: "Today's studio budget is used up. It resets at midnight UTC (DAILY_STUDIO_BUDGET_USD).",
};

/**
 * For endpoints that spend money: same-origin and per-IP limits (guard), the studio key for studio tools,
 * then a reservation of `cents` from today's budget.
 */
export async function admit(request: Request, action: keyof typeof LIMITS, pot: Pot, cents: number): Promise<Admission> {
  const refused = guard(request, action);
  if (refused) return { refused };
  if (pot === "studio" && !isStudio(request)) {
    return { refused: Response.json({ error: "The studio is locked. Open /studio and enter the studio key.", code: "studio_locked" }, { status: 401 }) };
  }
  const reservation = await reserve(pot, cents);
  if (!reservation) return { refused: Response.json({ error: OVER[pot], code: "daily_limit" }, { status: 503 }) };
  // Analytics (task 08): spend per endpoint, and per preview funnel when the browser names its draft (X-Draft).
  // The free preview's group in the frames test (X-Variant, task 11): its first spend puts the funnel in it.
  const draft = request.headers.get("x-draft") ?? "";
  const variant = pot === "free" ? (request.headers.get("x-variant") ?? "") : "";
  await trackSpend(action, cents, { draftId: draft, mode: deploymentMode(), pot, variant });
  const giveBack = async (c?: number) => {
    const before = reservation.released;
    await release(reservation, c);
    await trackSpend(action, -(reservation.released - before), { draftId: draft, mode: deploymentMode(), pot });
  };
  return {
    refused: null,
    giveBack,
    settle: async (unitCents, jobs) => {
      const results = await Promise.allSettled(jobs);
      const ok = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const failed = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
      const certain = failed.filter(notSubmitted).length;
      if (certain) await giveBack(unitCents * certain);
      return { ok, failed, each: results.map((r) => (r.status === "fulfilled" ? r.value : null)) };
    },
  };
}
