"use client";

import { useEffect, useRef, useState } from "react";
import type { Sample } from "@/lib/sample";

// A real movie sample on the landing page (audit task 09). It starts silent, with captions, and plays only while it is
// on screen. Sound comes on only when the visitor taps. With reduced motion, or on a slow or data-saving connection,
// it stays a poster until tapped.

type Connection = { saveData?: boolean; effectiveType?: string };

function shouldAutoplay(): boolean {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const c = (navigator as Navigator & { connection?: Connection }).connection;
  return !(c?.saveData || /(^|-)2g$/.test(c?.effectiveType ?? ""));
}

export default function SampleMovie({ sample, title }: { sample: Sample; title: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [started, setStarted] = useState(false);
  const retried = useRef(false);
  const onScreen = useRef(false);

  // The film once failed to load on a slow connection and stayed a poster for good: it gets one more try by itself,
  // and a fresh one with every tap.
  const retry = () => {
    if (retried.current) return;
    retried.current = true;
    ref.current?.load();
    if (onScreen.current && shouldAutoplay())
      ref.current?.play().then(
        () => setStarted(true),
        () => undefined,
      );
  };

  useEffect(() => {
    const v = ref.current;
    if (!v || !shouldAutoplay() || !("IntersectionObserver" in window)) return;
    const io = new IntersectionObserver(([e]) => {
      onScreen.current = e.isIntersecting;
      if (e.isIntersecting) {
        v.play()
          .then(() => setStarted(true))
          .catch(() => undefined); // the browser refused autoplay: the poster stays until a tap
      } else v.pause();
    });
    io.observe(v);
    return () => io.disconnect();
  }, []);

  const toggleSound = () => {
    const v = ref.current;
    if (!v) return;
    if (v.error) v.load();
    v.muted = !muted;
    setMuted(!muted);
    if (v.paused)
      v.play().then(
        () => setStarted(true),
        () => undefined,
      );
  };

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
        onError={retry}
        crossOrigin={/^https?:/.test(sample.captions) ? "anonymous" : undefined /* only captions from another address need it */}
      >
        {sample.captions && <track kind="captions" src={sample.captions} srcLang="en" label="English" default />}
      </video>
      <button
        type="button"
        onClick={toggleSound}
        className="btn absolute right-3 bottom-3 min-h-11 bg-white/90 px-4 py-2 text-sm text-foreground shadow-lg"
        aria-pressed={!muted}
      >
        {!started ? "▶ Play with sound" : muted ? "🔊 Tap for sound" : "🔇 Mute"}
      </button>
    </div>
  );
}
