import type { Metadata } from "next";
import GiftForm from "@/components/GiftForm";
import { GIFTS_ENABLED, MOVIE, OFFERS, usd } from "@/lib/offers";
import { CLOSED_NOTE, sales } from "@/lib/sales";

export const metadata: Metadata = { title: "Give a movie as a gift" };

export default function GiftPage() {
  const open = GIFTS_ENABLED && sales().open;
  return (
    <div className="mx-auto max-w-md px-4 py-12 text-center">
      <p className="text-5xl">🎁</p>
      <h1 className="mt-2 font-display text-3xl font-bold sm:text-4xl">Give a movie where their child is the hero</h1>
      <p className="mt-3 text-muted">
        You get a gift code and a card to print or send. The family adds one photo of their child, picks a story and gets the movie within{" "}
        {MOVIE.deliveryHours} hours. The code is valid for 12 months; unused, it can be refunded.
      </p>
      <div className="card mt-6 p-6">{open ? <GiftForm priceLabel={usd(OFFERS.gift.priceCents)} /> : <p className="font-bold">{CLOSED_NOTE}</p>}</div>
    </div>
  );
}
