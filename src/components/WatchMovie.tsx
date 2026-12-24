"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { SUPPORT_EMAIL } from "@/lib/offers";
import { shareLink, sharedNote } from "@/lib/share-link";

export default function WatchMovie() {
  const t = useSearchParams().get("t") ?? "";
  const [broken, setBroken] = useState(false);
  const [shared, setShared] = useState("");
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
      {/* Task 13: a cover before it plays, captions with the lines (CC), a download that works on phones. */}
      <video
        className="w-full rounded-2xl bg-black shadow-lg"
        src={src}
        poster={`${src}&part=cover`}
        controls
        playsInline
        preload="metadata"
        onError={() => setBroken(true)}
      >
        <track kind="captions" src={`${src}&part=captions`} srcLang="en" label="Captions" />
      </video>
      <div className="flex flex-wrap gap-3">
        <a className="btn btn-primary" href={`${src}&download=1`} download="my-movie.mp4">
          Download the movie (MP4)
        </a>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={async () => {
            setShared(sharedNote(await shareLink(window.location.href, "Our movie")));
          }}
        >
          Send the link to another device
        </button>
      </div>
      {shared && <p className="text-sm font-bold text-emerald-700">{shared}</p>}
      <p className="text-sm text-muted">
        On a phone, the download goes to your Files or Downloads. The link works on any device until you ask us to turn it off; please
        don&apos;t share it publicly.
      </p>
    </div>
  );
}
