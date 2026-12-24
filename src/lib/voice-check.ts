// Task 12: the name and the dedication, heard before payment (audit §01, §02, §18).
//
// The family can tell us how the name is said ("Maya" → "MY-uh"): the narrator reads that spelling, captions keep the
// name as typed. Before paying they hear the movie's last line, the dedication ("This movie is for Max, with love from
// Grandma."), in the voice of the movie, and confirm it. That recording is the one the movie ends with, and every
// other line of the movie is narrated with the same spelling of the name.
// This file is shared by the browser and the server (no secrets).

import { VOICES } from "@/lib/voices";

/** The family's voice: the movie's default narrator (the order desk keeps it unless the family asks otherwise). */
export const CHECK_VOICE = VOICES[0];
export const CHECK_LANG = "en" as const;

export const SAYING_MAX = 40;
export const DEDICATION_MAX = 80;

const normalize = (raw: string) =>
  raw
    .normalize("NFC")
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();

// How the name is said: letters (any alphabet), spaces, hyphens, apostrophes and periods, like a name.
const SAYING = /^\p{L}[\p{L}\p{M} .'-]*$/u;

/** "MY-uh": "" when the name is said as written, null when it can't be a spelling of a name. */
export function cleanSaying(raw: unknown): string | null {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return null;
  const s = normalize(raw);
  if (!s) return "";
  return s.length <= SAYING_MAX && SAYING.test(s) ? s : null;
}

// A dedication is a short sentence: letters, digits, spaces and everyday punctuation. No links or addresses: it is
// read aloud in the movie.
const DEDICATION = /^[\p{L}\p{M}\p{N} .,!?'"&():;-]+$/u;
const LINKISH = /@|https?:|www\.|\.(com|net|org|io|ru|co)\b/i;

/** The dedication as it is shown and read, or null if it can't be one (empty, too long, a link). */
export function cleanDedication(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = normalize(raw);
  if (!s || s.length > DEDICATION_MAX || !DEDICATION.test(s) || LINKISH.test(s)) return null;
  return s;
}

const FROM: Record<string, string> = { Mom: "Mom", Dad: "Dad", Grandma: "Grandma", Grandpa: "Grandpa" };

/** What the dedication says until the family changes it: who the movie is for, and from whom. */
export function defaultDedication(name: string, relationship: string): string {
  const from = FROM[relationship];
  return from ? `This movie is for ${name}, with love from ${from}.` : `This movie is for ${name}, with love.`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The text the narrator reads: the name, wherever it stands as a word of its own, in the family's spelling.
 * "Max's" becomes "MY-uh's"; "Maxine" stays "Maxine" (another word).
 */
export function spoken(text: string, name: string, saying: string): string {
  if (!saying || !name || saying === name) return text;
  return text.replace(new RegExp(`(?<![\\p{L}\\p{M}])${escape(name)}(?![\\p{L}\\p{M}])`, "gu"), saying);
}
