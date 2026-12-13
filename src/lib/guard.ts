import "server-only";

// Lightweight abuse protection for the endpoints that spend money (AI generations).
// - Same-origin check: browsers always send Origin on POST, so other sites can't drive our API.
// - Per-IP fixed-window limits, kept in memory. On Vercel (Fluid compute) instances are reused,
//   so this stops casual hammering; a shared store (Upstash/Redis) + Turnstile is the next step.

type Bucket = { count: number; reset: number };
const buckets = new Map<string, Bucket>();
const HOUR = 60 * 60 * 1000;

export const LIMITS = {
  upload: 20,
  avatar: 10,
  portraits: 6, // studio: 4 portrait variants per call
  repaint: 30, // studio: repaint one scene
  scenes: 10,
  clip: 4,
  film: 16, // 10-second shots for the studio cut (6 scenes, plus re-animating the ones that drift)
  voice: 12, // narration for a studio cut (one call narrates every scene)
  music: 3, // composing a story's soundtrack (done once per story, then pinned in stories.ts)
  check: 80, // face check of a painted scene (a preview checks 5–6, plus retakes)
  lab: 300, // likeness lab: comparing ways to keep the face (hidden page; a test run of 11 scenes is ~170 calls)
  checkout: 30,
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
