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
