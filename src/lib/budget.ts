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
  trailer: 1, // our own server making the free trailer's MP4 (about a minute of compute and storage)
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

/** A reservation remembers where it was made (which store, which day), so money goes back to the same place. */
export type Reservation = { pot: Pot; key: string; cents: number; store: Kv; released: number };

async function reserveIn(store: Kv, key: string, cents: number, cap: number): Promise<boolean> {
  const total = await store.incrBy(key, cents, TTL);
  if (total <= cap) return true;
  await store.incrBy(key, -cents, TTL); // give it back: this request is refused
  return false;
}

/**
 * Reserves `cents` from today's pot, or returns null when that would go over the ceiling.
 * If the shared store is unreachable, an in-memory counter takes over (per instance) rather than
 * either refusing everyone or spending without any ceiling.
 */
export async function reserve(pot: Pot, cents: number, now = new Date()): Promise<Reservation | null> {
  const key = `budget:${pot}:${day(now)}`;
  const res = (store: Kv): Reservation => ({ pot, key, cents, store, released: 0 });
  if (cents <= 0) return res(fallbackKv);
  const cap = dailyCapCents(pot);
  if (cents > cap) return null;
  const shared = kv();
  try {
    return (await reserveIn(shared, key, cents, cap)) ? res(shared) : null;
  } catch (e) {
    console.error("budget store unavailable, using the local counter", e);
    return (await reserveIn(fallbackKv, key, cents, cap)) ? res(fallbackKv) : null;
  }
}

/**
 * Gives back part (or all) of a reservation, for calls that certainly never reached fal. Goes to the same store
 * and the same day's counter as the reservation, and never gives back more than was reserved.
 */
export async function release(r: Reservation, cents = r.cents): Promise<void> {
  const amount = Math.min(cents, r.cents - r.released);
  if (amount <= 0) return;
  r.released += amount;
  await r.store.incrBy(r.key, -amount, TTL).catch((e) => console.error("budget release failed", r.key, e));
}

/** What a pot has spent today, in cents (for the team's own checks). */
export async function spentToday(pot: Pot, now = new Date()): Promise<number> {
  const v = await kv()
    .get(`budget:${pot}:${day(now)}`)
    .catch(() => null);
  return Number(v ?? 0);
}

/** True when fal certainly did not accept a job: it answered with an HTTP error status. Network errors are uncertain. */
export function notSubmitted(e: unknown): boolean {
  return typeof (e as { status?: unknown } | null)?.status === "number";
}
