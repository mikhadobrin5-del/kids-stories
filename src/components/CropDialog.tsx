"use client";

import { useEffect, useRef, useState } from "react";
import { type Crop, FRAME_ASPECT, MAX_ZOOM, type Rotation, type View, clampView, cropOf, rotatedSize } from "@/lib/photo-check";

/** The view that shows a saved crop again (zoom from its width, centre from its middle). */
function viewOf(crop: Crop | null | undefined, w: number, h: number): View {
  if (!crop) return { zoom: 1, cx: 0.5, cy: 0.5 };
  const r = rotatedSize(w, h, crop.rotate);
  const whole = cropOf({ zoom: 1, cx: 0.5, cy: 0.5 }, r.w, r.h, crop.rotate);
  return clampView({ zoom: whole.w / crop.w, cx: crop.x + crop.w / 2, cy: crop.y + crop.h / 2 }, r.w, r.h);
}

/**
 * Task 10 (audit §04): crop a photo to just the child, and turn it the right way up. The frame is portrait 3:4, like
 * the photo slots. Drag to move, pinch, scroll or use the slider to zoom; arrow keys and +/− work too.
 * `src` is the upright working copy (`width` × `height` pixels).
 */
export function CropDialog({
  src,
  width,
  height,
  initial,
  name,
  onDone,
  onCancel,
}: {
  src: string;
  width: number;
  height: number;
  initial?: Crop | null;
  name: string;
  onDone: (crop: Crop) => void;
  onCancel: () => void;
}) {
  const [rotate, setRotate] = useState<Rotation>(initial?.rotate ?? 0);
  const [view, setView] = useState<View>(() => viewOf(initial, width, height));
  const [frameW, setFrameW] = useState(0);
  const frame = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const r = rotatedSize(width, height, rotate);
  const frameH = frameW / FRAME_ASPECT;
  const s = frameW ? Math.max(frameW / r.w, frameH / r.h) * view.zoom : 0;

  const move = (next: (v: View) => View) => setView((v) => clampView(next(v), r.w, r.h));

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setFrameW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const body = document.body.style.overflow;
    document.body.style.overflow = "hidden"; // the page doesn't scroll under the dialog
    el.focus();
    return () => {
      ro.disconnect();
      document.body.style.overflow = body;
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onCancel]);

  // Wheel zoom needs a non-passive listener to keep the page still.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const k = Math.exp(-e.deltaY * 0.002);
      setView((v) => clampView({ ...v, zoom: v.zoom * k }, r.w, r.h));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [r.w, r.h]);

  function onPointerDown(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function onPointerMove(e: React.PointerEvent) {
    const p = pointers.current;
    const before = p.get(e.pointerId);
    if (!before || !s) return;
    const now = { x: e.clientX, y: e.clientY };
    if (p.size === 1) {
      const dx = now.x - before.x;
      const dy = now.y - before.y;
      move((v) => ({ ...v, cx: v.cx - dx / (s * r.w), cy: v.cy - dy / (s * r.h) }));
    } else if (p.size === 2) {
      const other = [...p.entries()].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const d0 = Math.hypot(before.x - other.x, before.y - other.y);
        const d1 = Math.hypot(now.x - other.x, now.y - other.y);
        if (d0 > 0) move((v) => ({ ...v, zoom: v.zoom * (d1 / d0) }));
      }
    }
    p.set(e.pointerId, now);
  }
  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
  }
  function onKeyDown(e: React.KeyboardEvent) {
    const step = 0.02 / view.zoom;
    const keys: Record<string, (v: View) => View> = {
      ArrowLeft: (v) => ({ ...v, cx: v.cx - step }),
      ArrowRight: (v) => ({ ...v, cx: v.cx + step }),
      ArrowUp: (v) => ({ ...v, cy: v.cy - step }),
      ArrowDown: (v) => ({ ...v, cy: v.cy + step }),
      "+": (v) => ({ ...v, zoom: v.zoom * 1.1 }),
      "=": (v) => ({ ...v, zoom: v.zoom * 1.1 }),
      "-": (v) => ({ ...v, zoom: v.zoom / 1.1 }),
    };
    const k = keys[e.key];
    if (!k) return;
    e.preventDefault();
    move(k);
  }
  function turn() {
    setRotate((x) => ((x + 90) % 360) as Rotation);
    setView({ zoom: 1, cx: 0.5, cy: 0.5 });
  }

  // The upright photo, turned and scaled so the view's centre sits in the middle of the frame.
  const transform = s
    ? `translate(${frameW / 2}px, ${frameH / 2}px) translate(${-(view.cx - 0.5) * r.w * s}px, ${-(view.cy - 0.5) * r.h * s}px) rotate(${rotate}deg) scale(${s}) translate(${-width / 2}px, ${-height / 2}px)`
    : "scale(0)";

  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/70 p-3" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-title"
        className="card w-full max-w-sm animate-pop space-y-3 p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div>
          <h3 id="crop-title" className="font-display text-xl font-bold">
            Crop to just {name}
          </h3>
          <p className="text-sm text-muted">Drag to move, pinch or zoom to keep {name}&apos;s face big in the frame.</p>
        </div>
        <div
          ref={frame}
          tabIndex={0}
          role="application"
          aria-label={`Photo of ${name}: drag to move, use the arrow keys to move and + or − to zoom`}
          data-testid="crop-frame"
          className="relative mx-auto aspect-[3/4] w-[min(100%,300px,calc((100dvh-235px)*0.75))] cursor-grab touch-none overflow-hidden rounded-2xl bg-black outline-none select-none focus-visible:ring-4 focus-visible:ring-accent/50 active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt=""
            draggable={false}
            className="pointer-events-none absolute top-0 left-0 max-w-none origin-top-left"
            style={{ width, height, transform }}
          />
          {/* Thirds, to place the face. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
            {Array.from({ length: 9 }, (_, i) => (
              <span key={i} className="border-[0.5px] border-white/30" />
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 text-sm font-bold">
          <span aria-hidden>🔍</span>
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={view.zoom}
            onChange={(e) => move((v) => ({ ...v, zoom: Number(e.target.value) }))}
            className="min-w-0 flex-1 accent-[var(--accent)]"
            aria-label="Zoom"
          />
          <button type="button" className="btn btn-ghost min-h-10 px-3 py-1.5 text-sm" onClick={turn} aria-label="Rotate">
            ↻
          </button>
          <button type="button" className="btn btn-ghost min-h-10 px-3 py-1.5 text-sm" onClick={() => setView({ zoom: 1, cx: 0.5, cy: 0.5 })}>
            Reset
          </button>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-ghost flex-1" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary flex-1" onClick={() => onDone(cropOf(view, r.w, r.h, rotate))}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
