import type { Metadata } from "next";
import GiftCardView from "@/components/GiftCardView";

export const metadata: Metadata = { title: "Your gift card", robots: { index: false }, referrer: "no-referrer" };

export default function GiftCardPage() {
  return (
    <div className="px-4 py-10 print:py-0">
      <GiftCardView mode="buyer" />
    </div>
  );
}
