"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { shareLink, sharedNote } from "@/lib/share-link";

type State = { status: "loading" | "making" | "done" | "failed" | "gone"; story?: string; seconds?: number };

/** How long to wait before looking again: often at first, then less often (a render takes about a minute). */
const nextLook = (n: number) => Math.min(15_000, 3_000 + n * 1_000);

// Task 13: the family's private link to the free trailer as a video file. It works on any device: the page asks the
// server how the video is coming along (each look also restarts a render that was stopped) and shows it when ready.
export default function TrailerLink() {
  const t = useSearchParams().get("t") ?? "";
  const [state, setState] = useState<State>({ status: t ? "loading" : "gone" });
  const [shared, setShared] = useState("");
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    if (!t) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async (n: number) => {
      let next: State | null = null;
      try {
        const r = await fetch(`/api/trailer?t=${encodeURIComponent(t)}`, { cache: "no-store" });
        const body = (await r.json().catch(() => ({}))) as Partial<State>;
        next = r.status === 404 ? { status: "gone" } : r.ok && body.status ? (body as State) : null;
      } catch {
        /* offline for a moment: look again */
      }
      if (stop) return;
      if (next) setState(next);
      if (!next || next.status === "making") timer = setTimeout(() => look(n + 1), nextLook(n));
    };
    look(0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [t]);

  const src = `/api/trailer/file?t=${encodeURIComponent(t)}`;
  if (state.status === "gone" || broken) {
    return (
      <p className="rounded-2xl bg-amber-50 p-4 font-bold text-amber-900">
        This video is no longer available. If you deleted your preview, its videos were deleted with it.
      </p>
    );
  }
  if (state.status === "loading") return <p className="text-muted">Loading…</p>;
  if (state.status === "failed") {
    return (
      <div className="space-y-3 rounded-2xl bg-amber-50 p-4 text-amber-900">
        <p className="font-bold">We couldn&apos;t make this video.</p>
        <p className="text-sm">Please open your preview again and press &ldquo;Save as video&rdquo; once more. Nothing else was lost.</p>
        {state.story && (
          <Link className="btn btn-ghost" href={`/create/${state.story}`}>
            Back to the preview
          </Link>
        )}
      </div>
    );
  }
  const shareButton = (
    <button type="button" className="btn btn-ghost" onClick={async () => setShared(sharedNote(await shareLink(window.location.href, "Our trailer")))}>
      Send the link to another device
    </button>
  );
  if (state.status === "making") {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-2xl bg-card p-4 shadow-sm" role="status">
          <span className="inline-block h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" aria-hidden />
          <p>
            <span className="font-bold">Making your video{state.seconds ? ` (${state.seconds} seconds)` : ""}.</span> It usually takes a minute or
            two. You can close this page: the video keeps being made, and this link shows it on any device.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">{shareButton}</div>
        {shared && <p className="text-sm font-bold text-emerald-700">{shared}</p>}
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <video className="w-full rounded-2xl bg-black shadow-lg" src={src} controls playsInline preload="metadata" onError={() => setBroken(true)} />
      <div className="flex flex-wrap gap-3">
        <a className="btn btn-primary" href={`${src}&download=1`} download="our-trailer.mp4">
          Download the video (MP4)
        </a>
        {shareButton}
      </div>
      {shared && <p className="text-sm font-bold text-emerald-700">{shared}</p>}
      <p className="text-sm text-muted">
        On a phone, the download goes to your Files or Downloads. The link works on any device while your preview is kept; please don&apos;t share it
        publicly.
      </p>
      {state.story && (
        <p>
          <Link className="font-bold text-accent underline" href={`/create/${state.story}`}>
            Back to the preview
          </Link>
        </p>
      )}
    </div>
  );
}
