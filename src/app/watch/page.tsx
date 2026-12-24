import type { Metadata } from "next";
import { Suspense } from "react";
import WatchMovie from "@/components/WatchMovie";

export const metadata: Metadata = { title: "Your movie", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function WatchPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="mb-6 font-display text-3xl font-bold">🎬 Your movie</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <WatchMovie />
      </Suspense>
    </div>
  );
}
