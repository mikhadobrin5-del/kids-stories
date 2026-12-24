import type { Metadata } from "next";
import GiftCardView from "@/components/GiftCardView";

export const metadata: Metadata = { title: "You've got a movie gift", robots: { index: false }, referrer: "no-referrer" };

export default function RedeemPage() {
  return (
    <div className="px-4 py-10">
      <GiftCardView mode="recipient" />
    </div>
  );
}
