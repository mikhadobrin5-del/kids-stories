"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { SUPPORT_EMAIL } from "@/lib/offers";

export default function WatchMovie() {
  const t = useSearchParams().get("t") ?? "";
  const [broken, setBroken] = useState(false);
  const src = `/api/watch?t=${encodeURIComponent(t)}`;
  if (!t || broken) {
    return (
      <p className="rounded-2xl bg-amber-50 p-4 font-bold text-amber-900">
        This link is no longer active. Please contact us{SUPPORT_EMAIL ? ` at ${SUPPORT_EMAIL}` : ""} for a new one.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <video
        className="w-full rounded-2xl bg-black shadow-lg"
        src={src}
        controls
        playsInline
        preload="metadata"
        onError={() => setBroken(true)}
      />
      <a className="btn btn-primary" href={`${src}&download=1`}>
        Download the movie (MP4)
      </a>
      <p className="text-sm text-muted">This link is private. Please don&apos;t share it publicly; ask us any time to turn it off.</p>
    </div>
  );
}
