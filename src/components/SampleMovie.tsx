"use client";

import { useEffect, useRef, useState } from "react";
import type { Sample } from "@/lib/sample";

// A real movie sample on the landing page (audit task 09). It starts silent, with captions, and plays only while it is
// on screen. Sound comes on only when the visitor taps. With reduced motion, or on a slow or data-saving connection,
// it stays a poster until tapped. The whole picture is the button, and it always says what is going on: a film that
// was still loading once looked broken.

type Connection = { saveData?: boolean; effectiveType?: string };
type State = "poster" | "loading" | "playing" | "paused" | "failed";

function shouldAutoplay(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const c = (navigator as Navigator & { connection?: Connection }).connection;
  return !(c?.saveData || /(^|-)2g$/.test(c?.effectiveType ?? ""));
}

export default function SampleMovie({ sample, title }: { sample: Sample; title: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [state, setState] = useState<State>("poster");
  const retried = useRef(false);
  const onScreen = useRef(false);
  const stopped = useRef(false); // paused by the visitor: scrolling back doesn't start it again

  const play = () => {
    const v = ref.current;
    if (!v) return;
    if (v.readyState < 3) setState("loading");
    v.play().catch((e: Error) => {
      // The browser refused to start by itself: the play button stays. A film that can't load comes to `broke`.
      if (e.name === "NotAllowedError") setState("poster");
    });
  };

  // The film once failed to load on a slow connection and stayed a poster for good: it gets one more try by itself,
  // and a fresh one with every tap.
  const broke = () => {
    if (retried.current) return setState("failed");
    retried.current = true;
    ref.current?.load();
    if (onScreen.current && !stopped.current) play();
  };

  useEffect(() => {
    const v = ref.current;
    if (!v || !shouldAutoplay() || !("IntersectionObserver" in window)) return;
    // Starts loading about a screen before it is reached, so it plays by the time it is seen.
    const near = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        v.preload = "auto";
        near.disconnect();
      },
      { rootMargin: "100% 0px" },
    );
    const io = new IntersectionObserver(([e]) => {
      onScreen.current = e.isIntersecting;
      if (!e.isIntersecting) v.pause();
      else if (!stopped.current) play();
    });
    near.observe(v);
    io.observe(v);
    return () => {
      near.disconnect();
      io.disconnect();
    };
  }, []);

  const sound = (on: boolean) => {
    if (ref.current) ref.current.muted = !on;
    setMuted(!on);
  };

  // A tap on the picture: starts it with sound, then turns the sound on if it began silently, then pauses.
  const tap = () => {
    const v = ref.current;
    if (!v) return;
    onScreen.current = true;
    if (!v.paused && !v.muted) {
      if (!v.currentTime) return; // still loading: an impatient second tap must not stop a film that is about to start
      stopped.current = true;
      return v.pause();
    }
    stopped.current = false;
    sound(true);
    if (v.error) v.load();
    if (v.paused) play();
  };

  const idle = state === "poster" || state === "paused" || state === "failed";
  return (
    <div className="relative overflow-hidden rounded-[1.75rem] bg-black shadow-2xl shadow-black/20 ring-4 ring-white">
      <video
        ref={ref}
        className="aspect-video w-full object-cover"
        src={sample.video}
        poster={sample.poster || undefined}
        muted
        loop
        playsInline
        preload="none"
        aria-label={title}
        onPlaying={() => setState("playing")}
        onWaiting={() => setState("loading")}
        onPause={() => setState((s) => (s === "failed" ? s : "paused"))}
        onError={broke}
        crossOrigin={/^https?:/.test(sample.captions) ? "anonymous" : undefined /* only captions from another address need it */}
      >
        {sample.captions && <track kind="captions" src={sample.captions} srcLang="en" label="English" default />}
      </video>
      <button
        type="button"
        onClick={tap}
        className="absolute inset-0 flex cursor-pointer flex-col items-center justify-center gap-3 text-white"
        aria-label={idle ? "Play the movie with sound" : muted ? "Turn the sound on" : "Pause the movie"}
      >
        {idle && (
          <span aria-hidden className="flex size-20 items-center justify-center rounded-full bg-white/90 pl-1.5 text-3xl text-accent shadow-xl">
            ▶
          </span>
        )}
        {state === "loading" && (
          <span aria-hidden className="size-14 rounded-full border-4 border-white/40 border-t-white motion-safe:animate-spin" />
        )}
        <span role="status" className={state === "loading" || state === "failed" ? "rounded-full bg-black/60 px-4 py-1.5 text-sm font-bold" : "sr-only"}>
          {state === "loading" ? "Loading the movie…" : state === "failed" ? "The movie didn't load. Tap to try again." : ""}
        </span>
      </button>
      {!idle && (
        <button
          type="button"
          onClick={() => sound(muted)}
          className="btn absolute right-3 bottom-3 min-h-11 bg-white/90 px-4 py-2 text-sm text-foreground shadow-lg"
          aria-pressed={!muted}
        >
          {muted ? "🔊 Tap for sound" : "🔇 Mute"}
        </button>
      )}
    </div>
  );
}
