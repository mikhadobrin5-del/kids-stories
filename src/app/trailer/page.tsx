import type { Metadata } from "next";
import { Suspense } from "react";
import TrailerLink from "@/components/TrailerLink";

export const metadata: Metadata = { title: "Your trailer", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function TrailerPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="mb-6 font-display text-3xl font-bold">🎬 Your trailer</h1>
      <Suspense fallback={<p className="text-muted">Loading…</p>}>
        <TrailerLink />
      </Suspense>
    </div>
  );
}
