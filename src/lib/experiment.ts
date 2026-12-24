// Task 11: the "3 frames vs 7" preview test (audit §18).
//
// f3: the hero portrait and the story's first two scenes, then it stops on a question ("Can Max save the coral
// city?"). The rest of the story is painted for the full movie.
// f7: the hero portrait and every scene (6–7 frames): the preview as it was before the test.
// Same stories, offer and prices in both. Each anonymous browser session gets one variant for good: a stable hash of
// a random id kept on the device (no account, no cookie, nothing about the family).
//
// The test is off unless NEXT_PUBLIC_FRAMES_TEST=on (the audit: test one thing at a time, after the first
// end-to-end order). Off, everyone gets f7 and nothing is counted. The studio always gets f7.
// `?frames=3` or `?frames=7` on a story's page shows that variant to the team without counting it.
// This file is shared by the browser and the server (no secrets).

export const FRAMES_TEST = "frames-v1";
export const VARIANTS = ["f3", "f7"] as const;
export type Variant = (typeof VARIANTS)[number];

export const VARIANT_LABEL: Record<Variant, string> = {
  f3: "3 frames (portrait + 2 scenes + a question)",
  f7: "All frames (portrait + every scene)",
};

/** Scenes painted before payment in the short variant (with the portrait: three frames). */
export const SHORT_SCENES = 2;

/** The anonymous session id kept on the device (localStorage `tmm:anon`): a random UUID. */
export const ANON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isVariant = (x: unknown): x is Variant => typeof x === "string" && (VARIANTS as readonly string[]).includes(x);

/** Is the test running? A build-time switch: the same answer in the browser and on the server. */
export function framesTestOn(): boolean {
  return process.env.NEXT_PUBLIC_FRAMES_TEST === "on";
}

/** FNV-1a (32-bit): a small stable hash, the same in every browser and on the server. */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The variant of an anonymous session: stable for the session, about half and half across sessions. */
export function variantFor(anonId: string): Variant {
  return VARIANTS[fnv1a(`${FRAMES_TEST}:${anonId.toLowerCase()}`) % VARIANTS.length];
}

// The pack's price test (task 14): $69 against $79, a stable group per anonymous visitor, like the frames test.
export const PACK_TEST = "pack-price-v1";
export const PRICE_GROUPS = ["p6900", "p7900"] as const;
export type PriceGroup = (typeof PRICE_GROUPS)[number];
export const isPriceGroup = (x: unknown): x is PriceGroup => typeof x === "string" && (PRICE_GROUPS as readonly string[]).includes(x);
/** The price group of an anonymous session (an independent split from the frames test). */
export const priceGroupFor = (anonId: string): PriceGroup => PRICE_GROUPS[fnv1a(`${PACK_TEST}:${anonId.toLowerCase()}`) % PRICE_GROUPS.length];
export const priceOf = (g: PriceGroup) => Number(g.slice(1));

/** How many of the story's scenes the preview paints before payment. */
export function previewSceneCount(variant: Variant | undefined, total: number): number {
  return variant === "f3" ? Math.min(SHORT_SCENES, total) : total;
}

type IdStore = Pick<Storage, "getItem" | "setItem">;

/**
 * The browser's anonymous session id: a random id kept in local storage (`tmm:anon`), nothing about the family.
 * Where storage is unavailable or refuses to save, the page keeps one id in memory, so a page's visit and its
 * preview are always counted in the same group (Codex review, task 11).
 */
export function anonKeeper(storage: () => IdStore, make: () => string): () => string {
  let id = "";
  return () => {
    if (id) return id;
    try {
      const kept = storage().getItem("tmm:anon");
      if (kept && ANON_ID.test(kept)) return (id = kept);
    } catch {
      /* no storage: one id for this page */
    }
    id = make();
    try {
      storage().setItem("tmm:anon", id);
    } catch {
      /* private mode: a session of one page */
    }
    return id;
  };
}

/** `?frames=3` / `?frames=7`: the team looks at a variant (not counted). */
export function forcedVariant(search: string): Variant | null {
  const v = new URLSearchParams(search).get("frames");
  return v === "3" ? "f3" : v === "7" ? "f7" : null;
}
