"use client";

import { useSyncExternalStore } from "react";
import { anonKeeper, priceGroupFor, priceOf } from "@/lib/experiment";
import { OFFERS, PACK_PRICE_TEST, perMovie, usd } from "@/lib/offers";

const anonId = anonKeeper(
  () => localStorage,
  () => crypto.randomUUID(),
);
const noop = () => () => {};

/** The pack's price on the landing: this visitor's group while the price test runs (task 14), the same as the order card. */
export default function PackPrice() {
  const cents = useSyncExternalStore(
    noop,
    () => (PACK_PRICE_TEST ? priceOf(priceGroupFor(anonId())) : OFFERS.pack3.priceCents),
    () => OFFERS.pack3.priceCents,
  );
  return (
    <>
      {usd(cents)} <span className="text-base font-extrabold text-accent">{perMovie("pack3", cents)} per movie</span>
    </>
  );
}
