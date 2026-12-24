"use client";

import { useState, useSyncExternalStore } from "react";
import type { Checks, Crop } from "@/lib/photo-check";

/**
 * A photo in the form. `file` is the upright JPEG working copy (no hidden data); `baseUrl` shows it, `url` shows the
 * kept part (the crop) and is the same as `baseUrl` until a crop is made.
 */
export type Photo = {
  id: string;
  file: File;
  baseUrl: string;
  url: string;
  slot: number;
  width: number;
  height: number;
  /** The original photo's shorter side, in its own pixels. */
  short: number;
  crop: Crop | null;
  checks: Checks;
};

// Task 10 (audit §04): one clear photo is enough, so one big slot comes first. More angles are optional and help a
// little: a smile carries the teeth and cheeks, a turned head the profile, a full-length photo the height and build.
export const SLOTS = [
  { title: "Face close-up", hint: "Face big, looking at the camera, in daylight", icon: "close" },
  { title: "Big smile", hint: "Close-up with a natural smile", icon: "smile" },
  { title: "Turned a little", hint: "Head turned to the left or right", icon: "side" },
  { title: "Head to toe", hint: "Standing, so we see height and build", icon: "body" },
] as const;

export const MAX_PHOTOS = SLOTS.length;

// iPhone converts HEIC to JPEG itself when the page doesn't list HEIC, so iPhones and iPads get the short list.
// Elsewhere HEIC files (from an iPhone, on a computer) can be chosen too and are converted in the browser.
const BASE_ACCEPT = "image/jpeg,image/png,image/webp";
const WITH_HEIC = `${BASE_ACCEPT},image/heic,image/heif,.heic,.heif`;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const noSubscribe = () => () => {};
const useAccept = () =>
  useSyncExternalStore(
    noSubscribe,
    () => (isApple() ? BASE_ACCEPT : WITH_HEIC),
    () => BASE_ACCEPT,
  );

/** What to tell the family about a photo: one concrete fix per problem. */
export function photoHints(c: Checks, name: string): { key: keyof Checks; text: string }[] {
  const out: { key: keyof Checks; text: string }[] = [];
  if (c.blurry) out.push({ key: "blurry", text: "Looks a little blurry. A sharper photo gives a closer likeness: in good light, with the phone held still." });
  if (c.dark) out.push({ key: "dark", text: "Looks dark. A photo in daylight or by a window works best." });
  if (c.small) out.push({ key: "small", text: "Low resolution. The original photo works better than a screenshot or a photo saved from a chat." });
  if (c.wide) out.push({ key: "wide", text: `Anyone else in this photo? Crop it to just ${name}.` });
  return out;
}

const BADGE: Record<keyof Checks, string> = { blurry: "⚠️ Blurry", dark: "⚠️ Dark", small: "⚠️ Low resolution", wide: "✂️ Crop?" };

function Guide({ kind, className = "h-12 w-12 sm:h-14 sm:w-14" }: { kind: (typeof SLOTS)[number]["icon"]; className?: string }) {
  // A frame showing how big the child should be in the photo.
  return (
    <svg viewBox="0 0 60 60" aria-hidden className={`${className} text-accent`}>
      <rect x="4" y="4" width="52" height="52" rx="8" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" opacity=".5" />
      {kind === "body" ? (
        <g fill="currentColor">
          <circle cx="30" cy="15" r="6" />
          <path d="M22 24h16l-2 16h-3l-1 12h-4l-1-12h-3z" />
        </g>
      ) : (
        <g>
          <path d="M14 56c1-10 8-14 16-14s15 4 16 14z" fill="currentColor" opacity=".35" />
          {kind === "side" ? (
            <>
              <ellipse cx="29" cy="27" rx="14" ry="16" fill="currentColor" />
              <path d="M42 26l5 5-5 1z" fill="currentColor" />
              <circle cx="36" cy="24" r="1.8" fill="white" />
            </>
          ) : (
            <>
              <ellipse cx="30" cy="27" rx="15" ry="16" fill="currentColor" />
              <circle cx="24.5" cy="24" r="1.8" fill="white" />
              <circle cx="35.5" cy="24" r="1.8" fill="white" />
              {kind === "smile" ? (
                <path d="M23 31q7 7 14 0" stroke="white" strokeWidth="2.2" fill="none" strokeLinecap="round" />
              ) : (
                <path d="M26 33h8" stroke="white" strokeWidth="2.2" strokeLinecap="round" />
              )}
            </>
          )}
        </g>
      )}
    </svg>
  );
}

// Drawn examples (never a real child): a good photo next to a common mistake.
type Sample = "big" | "far" | "one" | "group" | "clear" | "blurry" | "open" | "covered";
function Face({ x, y, r, cover }: { x: number; y: number; r: number; cover?: boolean }) {
  return (
    <g>
      <path d={`M${x - r * 1.3} ${y + r * 2.6}c${r * 0.1}-${r * 1.2} ${r * 0.6}-${r * 1.5} ${r * 1.3}-${r * 1.5}s${r * 1.2} ${r * 0.3} ${r * 1.3} ${r * 1.5}z`} fill="#f59e7c" opacity=".55" />
      <circle cx={x} cy={y} r={r} fill="#f8b98f" />
      <path d={`M${x - r} ${y - r * 0.15}q${r} -${r * 1.4} ${r * 2} 0`} fill="#7a4a2a" />
      {cover ? (
        <>
          <rect x={x - r * 0.8} y={y - r * 0.15} width={r * 0.7} height={r * 0.38} rx={r * 0.1} fill="#1f1640" />
          <rect x={x + r * 0.1} y={y - r * 0.15} width={r * 0.7} height={r * 0.38} rx={r * 0.1} fill="#1f1640" />
          <path d={`M${x - r * 1.15} ${y - r * 0.55}h${r * 2.3}l-${r * 0.3}-${r * 0.7}h-${r * 1.7}z`} fill="#ff5a36" />
        </>
      ) : (
        <>
          <circle cx={x - r * 0.35} cy={y + r * 0.05} r={r * 0.1} fill="#1f1640" />
          <circle cx={x + r * 0.35} cy={y + r * 0.05} r={r * 0.1} fill="#1f1640" />
        </>
      )}
      <path d={`M${x - r * 0.3} ${y + r * 0.45}q${r * 0.3} ${r * 0.25} ${r * 0.6} 0`} stroke="#1f1640" strokeWidth={Math.max(0.8, r * 0.08)} fill="none" strokeLinecap="round" />
    </g>
  );
}
function Example({ kind }: { kind: Sample }) {
  const dark = kind === "blurry";
  return (
    <svg viewBox="0 0 48 60" aria-hidden className="h-16 w-[3.2rem] shrink-0 overflow-hidden rounded-lg">
      {dark && (
        <defs>
          <filter id="ex-blur">
            <feGaussianBlur stdDeviation="1.6" />
          </filter>
        </defs>
      )}
      <rect width="48" height="60" fill={dark ? "#4b4560" : "#dff1ff"} />
      <g filter={dark ? "url(#ex-blur)" : undefined} opacity={dark ? 0.6 : 1}>
        {kind === "far" ? (
          <Face x={24} y={34} r={4} />
        ) : kind === "group" ? (
          <>
            <Face x={11} y={26} r={7} />
            <Face x={37} y={26} r={7} />
            <Face x={24} y={30} r={8} />
          </>
        ) : (
          <Face x={24} y={26} r={12} cover={kind === "covered"} />
        )}
      </g>
    </svg>
  );
}
const PAIRS: { good: Sample; bad: Sample; yes: string; no: string }[] = [
  { good: "big", bad: "far", yes: "Face big and clear", no: "Too far away" },
  { good: "one", bad: "group", yes: "Only {name}", no: "Other people (crop them out)" },
  { good: "clear", bad: "blurry", yes: "Daylight, sharp", no: "Dark or blurry" },
  { good: "open", bad: "covered", yes: "Face uncovered", no: "Sunglasses, hats, filters" },
];

function Examples({ name }: { name: string }) {
  return (
    <div className="rounded-2xl bg-black/[0.03] p-3 sm:p-4">
      <p className="mb-2 text-sm font-extrabold">What works best</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {PAIRS.map((p) => (
          <li key={p.good} className="flex items-center gap-2 text-xs sm:text-sm">
            <Example kind={p.good} />
            <span className="min-w-0 flex-1 font-bold">
              <span className="text-emerald-700">✓</span> {p.yes.replace("{name}", name)}
            </span>
            <Example kind={p.bad} />
            <span className="min-w-0 flex-1 text-muted">
              <span className="text-red-600">✕</span> {p.no}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FileInput({ accept, multiple, onFiles }: { accept: string; multiple?: boolean; onFiles: (files: File[]) => void }) {
  return (
    <input
      type="file"
      accept={accept}
      multiple={multiple}
      className="sr-only"
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        onFiles(files);
      }}
    />
  );
}

const small = "btn btn-ghost min-h-10 whitespace-nowrap px-3.5 py-1.5 text-sm";

/**
 * The photo step: one big slot first ("One clear photo is enough"), then up to three optional angles. Several photos
 * picked or dropped at once fill the free slots in order, starting with the one that was tapped. Each photo can be
 * cropped and turned, and gets concrete hints from the checks made on the device.
 */
export function PhotoSlots({
  photos,
  name,
  preparing = 0,
  open = false,
  onAdd,
  onRemove,
  onCrop,
}: {
  photos: Photo[];
  name: string;
  /** Photos still being opened on the device. */
  preparing?: number;
  /** Show the optional angles straight away (the studio). */
  open?: boolean;
  /** `replace`: the photo the new one takes the place of, once it has opened. */
  onAdd: (files: File[], slot?: number, replace?: string) => void;
  onRemove: (id: string) => void;
  onCrop: (id: string) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [more, setMore] = useState(false);
  const accept = useAccept();
  const main = photos.find((p) => p.slot === 0) ?? null;
  const extra = SLOTS.map((s, i) => ({ ...s, i })).slice(1);
  const showMore = open || more || photos.some((p) => p.slot > 0);
  const hints = main ? photoHints(main.checks, name) : [];

  return (
    <div
      className={`space-y-3 rounded-2xl transition ${dragging ? "bg-orange-50 ring-4 ring-accent/40 ring-offset-4" : ""}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        onAdd(Array.from(e.dataTransfer.files));
      }}
    >
      {main ? (
        <div className="animate-pop space-y-3 rounded-2xl bg-orange-50/60 p-3" data-testid="main-photo">
          <div className="flex gap-3 sm:gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={main.url} alt={`Photo of ${name}`} className="aspect-[3/4] w-24 shrink-0 rounded-2xl object-cover shadow-md ring-2 ring-white min-[360px]:w-28 sm:w-36" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <p className="font-extrabold text-emerald-700">
                ✓ {photos.length} photo{photos.length > 1 ? "s" : ""} added
              </p>
              {hints.length > 0 ? (
                <ul className="space-y-1 text-sm" data-testid="photo-hints">
                  {hints.map((h) => (
                    <li key={h.key}>⚠️ {h.text}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted">Looks good. You can crop it to just {name} if you like.</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={small} onClick={() => onCrop(main.id)}>
              ✂️ Crop
            </button>
            <label className={`${small} cursor-pointer`}>
              ↻ Change
              <FileInput accept={accept} onFiles={(files) => onAdd(files.slice(0, 1), 0, main.id)} />
            </label>
            <button type="button" className={small} onClick={() => onRemove(main.id)} aria-label="Remove this photo">
              ✕ Remove
            </button>
          </div>
        </div>
      ) : (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-accent/40 bg-orange-50/60 px-4 py-6 text-center transition hover:bg-orange-50 sm:py-8">
          <Guide kind="close" className="h-16 w-16 sm:h-20 sm:w-20" />
          <span className="font-display text-xl font-bold text-foreground">One clear photo is enough</span>
          <span className="text-sm font-bold text-accent/80">{SLOTS[0].hint}</span>
          <span className="btn btn-primary pointer-events-none mt-1">📷 {preparing ? "Opening your photo…" : "Choose a photo"}</span>
          <span className="hidden text-xs text-muted sm:block">or drag it here</span>
          <FileInput accept={accept} multiple onFiles={(files) => onAdd(files, 0)} />
        </label>
      )}

      {preparing > 0 && main && (
        <p className="text-sm font-bold text-muted" role="status">
          Opening your photo…
        </p>
      )}

      {main && !showMore && (
        <button type="button" className="w-full rounded-2xl border-2 border-dashed border-black/10 px-4 py-3 text-left text-sm" onClick={() => setMore(true)}>
          <span className="font-extrabold text-accent">+ Add another angle</span> <span className="text-muted">(optional: a smile, a turned head, head to toe)</span>
        </button>
      )}

      {main && showMore && (
        <div>
          <p className="mb-2 text-sm">
            <span className="font-extrabold">More angles</span> <span className="text-muted">(optional, for an even closer likeness)</span>
          </p>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {extra.map((s) => {
              const p = photos.find((x) => x.slot === s.i);
              if (p) {
                const badge = photoHints(p.checks, name)[0];
                return (
                  <div key={s.title} className="relative aspect-[3/4] animate-pop overflow-hidden rounded-2xl shadow-md ring-2 ring-white">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.url} alt={s.title} className="h-full w-full object-cover" />
                    <button
                      type="button"
                      onClick={() => onRemove(p.id)}
                      aria-label={`Remove the ${s.title.toLowerCase()} photo`}
                      className="absolute top-1.5 right-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-lg text-white"
                    >
                      ×
                    </button>
                    <button
                      type="button"
                      onClick={() => onCrop(p.id)}
                      aria-label={`Crop the ${s.title.toLowerCase()} photo`}
                      className="absolute top-1.5 left-1.5 grid h-8 w-8 place-items-center rounded-full bg-black/60 text-sm text-white"
                    >
                      ✂️
                    </button>
                    <span className="absolute inset-x-1.5 bottom-1.5 truncate rounded-full bg-white/90 px-2 py-0.5 text-center text-[11px] font-extrabold sm:text-xs">
                      {badge ? BADGE[badge.key] : s.title}
                    </span>
                  </div>
                );
              }
              return (
                <label
                  key={s.title}
                  className="flex aspect-[3/4] cursor-pointer flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-accent/40 bg-orange-50/60 p-1.5 text-center transition hover:bg-orange-50"
                >
                  <Guide kind={s.icon} className="h-10 w-10 sm:h-12 sm:w-12" />
                  <span className="text-xs font-extrabold text-accent sm:text-sm">{s.title}</span>
                  <span className="hidden text-[11px] leading-snug font-bold text-accent/70 sm:block">{s.hint}</span>
                  <FileInput accept={accept} multiple onFiles={(files) => onAdd(files, s.i)} />
                </label>
              );
            })}
          </div>
        </div>
      )}

      <Examples name={name} />
    </div>
  );
}
