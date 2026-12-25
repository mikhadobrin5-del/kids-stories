import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import MyMovies from "@/components/MyMovies";
import { FAMILY_ENABLED } from "@/lib/offers";

export const metadata: Metadata = { title: "My movies", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function FamilyPage() {
  if (!FAMILY_ENABLED) notFound();
  return (
    <div className="mx-auto max-w-4xl px-4 py-10">
      <h1 className="font-display text-3xl font-bold sm:text-4xl">🎬 My movies</h1>
      <Suspense fallback={<p className="mt-6 text-muted">Loading…</p>}>
        <MyMovies />
      </Suspense>
    </div>
  );
}
