// The child's first name (audit check Q02): typed on any phone, in any alphabet, then said by the narrator, written in
// captions and emails. It never goes into a URL, an email subject, Stripe or analytics (tests check each).

const MAX = 40;
// A letter first; then letters, combining marks, spaces, apostrophes, hyphens and periods ("Anna-Maria", "O'Brien",
// "J. R.", "Zoë", "Мирослава", "李小龙", "محمد").
const NAME = /^\p{L}[\p{L}\p{M} .'-]*$/u;

/**
 * The name as we store and say it, or null if it can't be a name. Phones type "smart" punctuation and some send
 * decomposed accents, so it is normalized first: NFC, curly apostrophes to ', dashes to -, runs of spaces to one.
 */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw
    .normalize("NFC")
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[‐-―−]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return name.length <= MAX && NAME.test(name) ? name : null;
}

/** What the form says when a name doesn't pass. */
export const NAME_HINT = "Please use letters only: spaces, hyphens and apostrophes are fine.";
