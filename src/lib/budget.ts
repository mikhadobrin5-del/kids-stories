import "server-only";
import { type Kv, fallbackKv, kv } from "@/lib/kv";

// A daily ceiling on what the site may spend on AI, across every visitor and server instance.
// Each paid request reserves its estimated cost before it is sent to fal; when the day's budget
// is used up, new requests are refused until midnight UTC. Two separate pots:
//   free   — what anyone can trigger: previews, repaints, face checks, the 5-second teaser
//   studio — the team's tools: 10-second shots, narration, music, portrait variants, posters

/** Estimated cost of one call, in US cents (fal prices, December 2026; rounded up). */
export const COST_CENTS = {
  image: 4, // Nano Banana 2.1, one 1K image
  check: 1, // vision face check
  clip5: 21, // Kling 2.5 turbo, 5 s
  clip10: 42, // Kling 2.5 turbo, 10 s
  voiceLine: 2, // ElevenLabs TTS, one narrated line (~100 characters)
  music: 120, // ElevenLabs Music, a 90-second soundtrack
} as const;

export type Pot = "free" | "studio";

const DEFAULT_USD: Record<Pot, number> = { free: 10, studio: 15 };
const ENV: Record<Pot, string> = { free: "DAILY_BUDGET_USD", studio: "DAILY_STUDIO_BUDGET_USD" };

/** Today's ceiling for a pot, in cents. Set DAILY_BUDGET_USD / DAILY_STUDIO_BUDGET_USD to change it; 0 closes the pot. */
export function dailyCapCents(pot: Pot): number {
  const raw = process.env[ENV[pot]];
  const usd = raw !== undefined && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : DEFAULT_USD[pot];
  return Math.max(0, Math.round(usd * 100));
}

const day = (now = new Date()) => now.toISOString().slice(0, 10);
const TTL = 2 * 24 * 3600;

async function reserveIn(store: Kv, key: string, cents: number, cap: number): Promise<boolean> {
  const total = await store.incrBy(key, cents, TTL);
  if (total <= cap) return true;
  await store.incrBy(key, -cents, TTL); // give it back: this request is refused
  return false;
}

/**
 * Reserves `cents` from today's pot. Returns false when that would go over the ceiling.
 * If the shared store is unreachable, an in-memory counter takes over (per instance) rather than
 * either refusing everyone or spending without any ceiling.
 */
export async function reserve(pot: Pot, cents: number, now = new Date()): Promise<boolean> {
  if (cents <= 0) return true;
  const cap = dailyCapCents(pot);
  if (cents > cap) return false;
  const key = `budget:${pot}:${day(now)}`;
  try {
    return await reserveIn(kv(), key, cents, cap);
  } catch (e) {
    console.error("budget store unavailable, using the local counter", e);
    return reserveIn(fallbackKv, key, cents, cap);
  }
}

/** Gives back a reservation for a call that never reached fal (it failed before submitting). */
export async function refund(pot: Pot, cents: number, now = new Date()): Promise<void> {
  if (cents <= 0) return;
  const key = `budget:${pot}:${day(now)}`;
  await kv()
    .incrBy(key, -cents, TTL)
    .catch(() => fallbackKv.incrBy(key, -cents, TTL));
}

/** What a pot has spent today, in cents (for the team's own checks). */
export async function spentToday(pot: Pot, now = new Date()): Promise<number> {
  const v = await kv()
    .get(`budget:${pot}:${day(now)}`)
    .catch(() => null);
  return Number(v ?? 0);
}
