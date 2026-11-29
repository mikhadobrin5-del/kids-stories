// Prices in cents (USD). Change here and the site + checkout follow.
export const OFFERS = {
  single: { key: "single", movies: 1, priceCents: 3900, label: "1 movie" },
  pack3: { key: "pack3", movies: 3, priceCents: 6900, label: "3 movies" },
} as const;

export type OfferKey = keyof typeof OFFERS;

export function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export const BRAND = process.env.NEXT_PUBLIC_BRAND_NAME || "That's Me Movies";
export const COMPANY = process.env.NEXT_PUBLIC_COMPANY_NAME || "Timand Inc.";
export const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL || "hello@example.com";
/** "$23 per movie" style helper for packs. */
export function perMovie(key: OfferKey): string {
  return formatUsd(Math.round(OFFERS[key].priceCents / OFFERS[key].movies));
}
