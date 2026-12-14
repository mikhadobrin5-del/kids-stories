import "server-only";
import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";

// Task 12: what a name-check recording says, so checkout can trust it. The browser sends back the recording it
// confirmed with the spelling and the dedication; checkout accepts it only if this server made that recording for
// the same preview, name, spelling and dedication. Only a hash is kept (no name or dedication in the store), for as
// long as a preview's files live.

const KEY = (ref: string) => `name-rec:${createHash("sha256").update(ref).digest("hex")}`;
const TTL = 31 * 24 * 3600;

export type Heard = { draft: string; name: string; saying: string; dedication: string; voice: string; lang: string };

const sig = (h: Heard) => createHash("sha256").update(JSON.stringify([h.draft, h.name, h.saying, h.dedication, h.voice, h.lang])).digest("hex");

/** Notes what the recording `ref` says. */
export async function rememberRecording(ref: string, heard: Heard, at = Date.now()): Promise<void> {
  await kv().set(KEY(ref), JSON.stringify({ sig: sig(heard), voice: heard.voice, lang: heard.lang, at }), { ttlSeconds: TTL });
}

/**
 * The voice and language of the recording `ref` if it says exactly this (same preview, name, spelling and
 * dedication), otherwise null. Any voice the server used is accepted: the one it records with may change over time.
 */
export async function recordingSays(
  ref: string,
  heard: Omit<Heard, "voice" | "lang">,
): Promise<{ voice: string; lang: string; at: number } | null> {
  const raw = await kv().get(KEY(ref));
  if (!raw) return null;
  const rec = JSON.parse(raw) as { sig: string; voice: string; lang: string; at: number };
  return rec.sig === sig({ ...heard, voice: rec.voice, lang: rec.lang }) ? { voice: rec.voice, lang: rec.lang, at: rec.at } : null;
}
