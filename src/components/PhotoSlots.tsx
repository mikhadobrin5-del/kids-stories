"use client";

import { useState } from "react";

export type Photo = { id: string; file: File; url: string; slot: number; small?: boolean };

// What each photo is for. A close-up carries the face, a smile the teeth and cheeks, a turned head the
// profile, and a full-length photo the child's height and build (so the movie keeps them their real age).
export const SLOTS = [
  { title: "Face close-up", hint: "Face fills most of the photo, looking at the camera", icon: "close" },
  { title: "Big smile", hint: "Close-up with a natural smile", icon: "smile" },
  { title: "Turned a little", hint: "Head turned to the left or right", icon: "side" },
  { title: "Head to toe", hint: "Standing, so we see height and build", icon: "body" },
] as const;

export const MAX_PHOTOS = SLOTS.length;

/** A shorter side below this is too little detail for a good likeness. */
export const SMALL_PX = 700;

function Guide({ kind }: { kind: (typeof SLOTS)[number]["icon"] }) {
  // A frame showing how big the child should be in the photo.
  return (
    <svg viewBox="0 0 60 60" aria-hidden className="h-12 w-12 text-accent sm:h-14 sm:w-14">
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

const LIKENESS = ["", "OK", "Good", "Best", "Best"];

/**
 * Four guided photo slots. Several photos picked or dropped at once fill the free slots in order,
 * starting with the one that was tapped.
 */
export function PhotoSlots({
  photos,
  name,
  onAdd,
  onRemove,
}: {
  photos: Photo[];
  name: string;
  onAdd: (files: File[], slot?: number) => void;
  onRemove: (id: string) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const count = photos.length;
  const missing = SLOTS.map((s, i) => ({ ...s, i })).filter((s) => !photos.some((p) => p.slot === s.i));

  return (
    <div className="space-y-3">
      <div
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
        className={`grid grid-cols-2 gap-3 rounded-2xl transition sm:grid-cols-4 ${dragging ? "bg-orange-50 ring-4 ring-accent/40 ring-offset-4" : ""}`}
      >
        {SLOTS.map((s, i) => {
          const p = photos.find((x) => x.slot === i);
          if (p)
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
                <span className="absolute inset-x-1.5 bottom-1.5 truncate rounded-full bg-white/90 px-2 py-0.5 text-center text-xs font-extrabold">
                  {p.small ? "⚠️ Low resolution" : s.title}
                </span>
              </div>
            );
          return (
            <label
              key={s.title}
              className="flex aspect-[3/4] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-accent/40 bg-orange-50/60 p-2 text-center transition hover:bg-orange-50"
            >
              <Guide kind={s.icon} />
              <span className="text-sm font-extrabold text-accent">{s.title}</span>
              <span className="text-[11px] leading-snug font-bold text-accent/70 sm:text-xs">{s.hint}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="sr-only"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = "";
                  onAdd(files, i);
                }}
              />
            </label>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-bold">
          Likeness:{" "}
          <span className={count >= 3 ? "text-emerald-700" : count ? "text-accent" : "text-muted"}>
            {"●".repeat(Math.min(3, count))}
            {"○".repeat(3 - Math.min(3, count))} {LIKENESS[count] || "add photos"}
          </span>
        </span>
        <span className="text-muted">
          {count === 0
            ? "1 photo works. 3–4 photos give the closest likeness."
            : count < 3
              ? `Add a ${missing[0]?.title.toLowerCase()} photo for a closer likeness.`
              : photos.some((p) => p.small)
                ? "Swap the ⚠️ photo for a sharper one if you have it."
                : "Great set of photos."}
        </span>
      </div>

      <ul className="grid gap-x-4 gap-y-1 rounded-2xl bg-black/[0.03] p-4 text-sm sm:grid-cols-2">
        <li>✅ Sharp, in daylight, from the last month or two</li>
        <li>✅ Face big in the frame, nothing covering it</li>
        <li>✅ Only {name} in the photo</li>
        <li>✅ Original photos, not screenshots</li>
        <li>🚫 No sunglasses, hats, filters or face paint</li>
        <li>🚫 No group photos or far-away shots</li>
      </ul>
    </div>
  );
}
