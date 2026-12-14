// Prices in cents (USD). Change here and the site + checkout follow.
export const OFFERS = {
  single: { key: "single", movies: 1, priceCents: 3900, label: "1 movie" },
  pack3: { key: "pack3", movies: 3, priceCents: 6900, label: "3 movies" },
} as const;

export type OfferKey = keyof typeof OFFERS;

/**
 * The 3-movie pack stays off until a pack balance and self-service activation exist (launch task 14).
 * NEXT_PUBLIC_PACK_ENABLED=1 turns it back on everywhere: site, checkout, terms.
 */
export const PACK_ENABLED = process.env.NEXT_PUBLIC_PACK_ENABLED === "1";

/** The offers a family can buy right now, cheapest first. */
export const OFFERS_ON_SALE: OfferKey[] = PACK_ENABLED ? ["single", "pack3"] : ["single"];

export function onSale(key: unknown): key is OfferKey {
  return typeof key === "string" && (OFFERS_ON_SALE as string[]).includes(key);
}

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

/** "US$39" for places where the currency must be explicit (order card, checkout button, terms). */
export const usd = (cents: number) => `US${formatUsd(cents)}`;

/** "$23 per movie" style helper for packs. */
export function perMovie(key: OfferKey): string {
  return formatUsd(Math.round(OFFERS[key].priceCents / OFFERS[key].movies));
}

// What one paid movie is, in plain words. Shown next to every price, so a parent can say what they
// are buying before uploading a photo. Keep it true to what the studio actually delivers.
export const MOVIE = {
  length: "About 1 minute",
  scenes: "5–6 fully animated scenes from the story",
  voice: "Narrated with your child's name",
  music: "Original music",
  format: "HD 720p MP4 download + private viewing link",
  /** Who the stories are for: the form takes ages under 1 to 12. */
  ages: "For kids up to 12",
  deliveryHours: 48,
  refundDays: 14,
} as const;

export const MOVIE_POINTS = [
  `🎬 ${MOVIE.length}: ${MOVIE.scenes.toLowerCase()}`,
  `🎙️ ${MOVIE.voice}`,
  `🎵 ${MOVIE.music}`,
  `📩 ${MOVIE.format}, within ${MOVIE.deliveryHours} hours`,
  `💛 Not happy? Within ${MOVIE.refundDays} days of delivery we fix it or refund you in full`,
] as const;

export const BRAND = process.env.NEXT_PUBLIC_BRAND_NAME || "That's Me Movies";
export const COMPANY = process.env.NEXT_PUBLIC_COMPANY_NAME || "Timand Inc.";

/**
 * The support address, or null until a real one is set (NEXT_PUBLIC_SUPPORT_EMAIL).
 * Placeholder domains count as unset, so a template address can never reach a customer.
 */
export function supportEmail(raw = process.env.NEXT_PUBLIC_SUPPORT_EMAIL): string | null {
  const v = raw?.trim() ?? "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return null;
  if (/@(.+\.)?example\.(com|org|net)$/i.test(v)) return null;
  return v;
}

export const SUPPORT_EMAIL = supportEmail();
