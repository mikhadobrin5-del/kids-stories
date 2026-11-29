"use client";

import { useState } from "react";
import { OFFERS, type OfferKey, formatUsd } from "@/lib/offers";
import { type Story, personalize } from "@/lib/stories";

const RELATIONSHIPS = ["Parent", "Grandparent", "Aunt or Uncle", "Sibling", "Family friend", "Other"];
const OCCASIONS = ["🎂 Birthday", "🎄 Christmas", "🌟 A big achievement", "💛 Just because", "✨ Something else"];
const MAX_TRIES = 2; // first generation + one "try again"

type Phase = "form" | "working" | "reveal" | "error";

async function shrink(file: File): Promise<Blob> {
  // Downscale in the browser: faster upload, and keeps us under serverless body limits.
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This photo format can't be opened here. Please choose a JPG or PNG photo.");
  }
  const k = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * k);
  canvas.height = Math.round(bitmap.height * k);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not prepare this photo."))), "image/jpeg", 0.9),
  );
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data as T;
}

type Asset = { ref: string; url: string };

async function waitFor(requestId: string, timeoutMs = 4 * 60_000, kind: "image" | "video" = "image"): Promise<Asset> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, kind === "video" ? 5000 : 2500));
    const r = await fetch(`/api/job?id=${encodeURIComponent(requestId)}&kind=${kind}`).then((x) => x.json()).catch(() => null);
    if (r?.status === "done") return { ref: r.ref, url: r.url };
    if (r?.status === "failed") throw new Error("This image could not be created.");
  }
  throw new Error("This is taking longer than expected.");
}

export default function Wizard({ story }: { story: Story }) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [relationship, setRelationship] = useState("");
  const [occasion, setOccasion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [email, setEmail] = useState("");
  const [formError, setFormError] = useState("");

  const [phase, setPhase] = useState<Phase>("form");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [photoRef, setPhotoRef] = useState("");
  const [avatar, setAvatar] = useState<Asset | null>(null);
  // null = still painting, false = failed
  const [scenes, setScenes] = useState<(Asset | null | false)[]>([]);
  const [tries, setTries] = useState(0);
  const [offer, setOffer] = useState<OfferKey>("pack3");
  const [paying, setPaying] = useState(false);
  const [clip, setClip] = useState<{ state: "idle" | "working" | "done" | "failed"; url?: string }>({ state: "idle" });

  async function makeClip() {
    const first = scenes[0];
    if (!first) return;
    setClip({ state: "working" });
    try {
      const { requestId } = await postJson<{ requestId: string }>("/api/preview/clip", {
        imageRef: first.ref,
        story: story.slug,
        scene: story.scenes[0].key,
      });
      setClip({ state: "done", url: (await waitFor(requestId, 8 * 60_000, "video")).url });
    } catch {
      setClip({ state: "failed" });
    }
  }

  const childName = name.trim() || "your child";

  function next() {
    setFormError("");
    if (step === 1 && (!name.trim() || !relationship)) return setFormError("Please add their first name and your relationship.");
    if (step === 2 && !occasion) return setFormError("Please choose an occasion.");
    if (step === 3 && !file) return setFormError(`Please add a photo of ${childName}.`);
    if (step === 3 && !consent) return setFormError("Please confirm you have permission to use this photo.");
    if (step === 4) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setFormError("Please enter a valid email address.");
      return void generate();
    }
    setStep(step + 1);
  }

  async function generate() {
    setPhase("working");
    setError("");
    setScenes(story.scenes.map(() => null));
    setClip({ state: "idle" });
    setTries((t) => t + 1);
    try {
      let ref = photoRef;
      if (!ref) {
        setStatus("Uploading the photo…");
        const form = new FormData();
        form.append("photo", await shrink(file!), "photo.jpg");
        const r = await fetch("/api/upload", { method: "POST", body: form });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.error || "Upload failed.");
        ref = data.ref as string;
        setPhotoRef(ref);
      }

      setStatus(`Creating ${childName}'s character…`);
      const { requestId } = await postJson<{ requestId: string }>("/api/preview/avatar", { photoRef: ref });
      const hero = await waitFor(requestId);
      setAvatar(hero);

      setStatus(`Putting ${childName} into the story…`);
      const { jobs } = await postJson<{ jobs: { key: string; requestId: string }[] }>("/api/preview/scenes", {
        avatarRef: hero.ref,
        story: story.slug,
      });
      setPhase("reveal");
      await Promise.all(
        jobs.map(async (job, i) => {
          const asset = await waitFor(job.requestId).catch(() => false as const);
          setScenes((prev) => prev.map((v, j) => (j === i ? asset : v)));
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setPhase("error");
    }
  }

  async function checkout() {
    setPaying(true);
    try {
      const { url } = await postJson<{ url: string }>("/api/checkout", {
        story: story.slug,
        offer,
        childName: name.trim(),
        relationship,
        occasion,
        email,
        photoRef,
        avatarRef: avatar?.ref,
        sceneRefs: scenes.flatMap((x) => (x ? [x.ref] : [])),
      });
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Checkout failed.");
      setPaying(false);
    }
  }

  const input = "w-full rounded-2xl border border-black/10 bg-white px-4 py-3 text-lg outline-none focus:border-accent";
  const chip = (active: boolean) =>
    `rounded-full border px-4 py-2 font-semibold transition ${active ? "border-accent bg-accent text-white" : "border-black/10 bg-white"}`;

  if (phase === "working") {
    return (
      <div className="mt-10 rounded-3xl bg-white p-10 text-center shadow-sm">
        <div className="mx-auto h-12 w-12 animate-spin rounded-full border-4 border-accent/20 border-t-accent" />
        <p className="mt-6 text-xl font-bold">{status}</p>
        <p className="mt-2 text-muted">This usually takes 1–2 minutes. Please keep this page open.</p>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="mt-10 rounded-3xl bg-white p-10 text-center shadow-sm">
        <p className="text-xl font-bold">Oops, the studio hit a snag.</p>
        <p className="mt-2 text-muted">{error}</p>
        <button onClick={() => generate()} className="mt-6 rounded-full bg-accent px-6 py-3 font-bold text-white">
          Try again
        </button>
      </div>
    );
  }

  if (phase === "reveal") {
    const done = scenes.filter((s) => s !== null).length;
    const allDone = done === scenes.length;
    return (
      <div className="mt-8">
        <h2 className="text-center text-2xl font-extrabold">Here&apos;s {childName} as the hero!</h2>
        {avatar && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatar.url} alt={`${childName} as an animated character`} className="mx-auto mt-4 h-56 rounded-3xl object-cover shadow" />
        )}
        <div className="mt-6 space-y-6">
          {story.scenes.map((scene, i) => (
            <figure key={scene.key} className="overflow-hidden rounded-3xl bg-white shadow-sm">
              {scenes[i] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={(scenes[i] as Asset).url} alt="" className="aspect-[21/9] w-full object-cover" />
              ) : scenes[i] === false ? (
                <div className="flex aspect-[21/9] items-center justify-center bg-black/5 text-muted">This scene will be in the movie</div>
              ) : (
                <div className="flex aspect-[21/9] animate-pulse items-center justify-center bg-amber-50 text-muted">Painting scene {i + 1}…</div>
              )}
              <figcaption className="p-4 text-lg">{personalize(scene.caption, childName)}</figcaption>
              {i === 0 && scenes[0] && (
                <div className="px-4 pb-4">
                  {clip.state === "idle" && (
                    <button onClick={makeClip} className="rounded-full border-2 border-accent px-5 py-2 font-bold text-accent">
                      ▶ Watch {childName} come alive (5-second clip)
                    </button>
                  )}
                  {clip.state === "working" && (
                    <p className="animate-pulse text-muted">Animating {childName}… this takes 1–3 minutes.</p>
                  )}
                  {clip.state === "done" && clip.url && (
                    <video src={clip.url} controls autoPlay muted loop playsInline className="w-full rounded-2xl" />
                  )}
                  {clip.state === "failed" && <p className="text-muted">The clip couldn&apos;t be made this time.</p>}
                </div>
              )}
            </figure>
          ))}
        </div>

        {allDone && tries < MAX_TRIES && (
          <p className="mt-4 text-center">
            <button onClick={() => generate()} className="font-bold text-accent underline">
              Not quite {childName}? Try another version
            </button>
          </p>
        )}

        <div className="mt-8 rounded-3xl bg-white p-6 shadow-sm">
          <h3 className="text-xl font-extrabold">Unlock the full animated movie</h3>
          <p className="mt-1 text-muted">Narrated, with music, delivered by email within 48 hours. Watch on phone, tablet or TV.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {(Object.keys(OFFERS) as OfferKey[]).map((k) => (
              <label key={k} className={`cursor-pointer rounded-2xl border-2 p-4 ${offer === k ? "border-accent" : "border-black/10"}`}>
                <input type="radio" name="offer" className="sr-only" checked={offer === k} onChange={() => setOffer(k)} />
                <span className="block text-lg font-extrabold">{OFFERS[k].label}</span>
                <span className="text-2xl font-extrabold">{formatUsd(OFFERS[k].priceCents)}</span>
                {k === "pack3" && (
                  <span className="ml-2 text-sm font-bold text-accent">
                    {formatUsd(Math.round(OFFERS.pack3.priceCents / 3))} per movie
                  </span>
                )}
              </label>
            ))}
          </div>
          {error && <p className="mt-3 text-red-600">{error}</p>}
          <button
            onClick={checkout}
            disabled={paying || !allDone}
            className="mt-5 w-full rounded-full bg-accent px-6 py-4 text-lg font-bold text-white disabled:opacity-50"
          >
            {!allDone ? `Finishing the preview… (${done}/${scenes.length})` : paying ? "Opening checkout…" : "Continue to checkout"}
          </button>
          <p className="mt-3 text-center text-sm text-muted">Secure payment by Stripe · Love it or your money back</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-8 rounded-3xl bg-white p-6 shadow-sm sm:p-8">
      <p className="text-sm font-bold text-muted">Step {step} of 4</p>

      {step === 1 && (
        <div className="mt-3 space-y-5">
          <h2 className="text-2xl font-extrabold">Tell us about the hero</h2>
          <input className={input} placeholder="Child's first name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          <div>
            <p className="mb-2 font-bold">You are their…</p>
            <div className="flex flex-wrap gap-2">
              {RELATIONSHIPS.map((r) => (
                <button key={r} type="button" className={chip(relationship === r)} onClick={() => setRelationship(r)}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="mt-3 space-y-5">
          <h2 className="text-2xl font-extrabold">What&apos;s the occasion?</h2>
          <div className="flex flex-wrap gap-2">
            {OCCASIONS.map((o) => (
              <button key={o} type="button" className={chip(occasion === o)} onClick={() => setOccasion(o)}>
                {o}
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="mt-3 space-y-4">
          <h2 className="text-2xl font-extrabold">Add a photo of {childName}</h2>
          <p className="text-muted">One clear, recent, front-facing photo. Good light, nothing covering the face, only {childName} in the picture.</p>
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-3xl border-2 border-dashed border-black/15 p-6 text-center">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="Selected photo" className="h-48 rounded-2xl object-cover" />
            ) : (
              <span className="text-lg font-bold text-accent">📷 Choose a photo</span>
            )}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                setPhotoRef("");
                setPreview(f ? URL.createObjectURL(f) : null);
              }}
            />
          </label>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-1 h-5 w-5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>I&apos;m a parent, grandparent or guardian, and I have permission to use this child&apos;s photo to create their movie.</span>
          </label>
          <p className="text-sm text-muted">🔒 Used only to make this movie. Never shared, never used to train AI. Deleted automatically within 30 days.</p>
        </div>
      )}

      {step === 4 && (
        <div className="mt-3 space-y-4">
          <h2 className="text-2xl font-extrabold">Where should we send the preview?</h2>
          <input className={input} type="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <p className="text-sm text-muted">Free preview. You only pay if you love it.</p>
        </div>
      )}

      {formError && <p className="mt-4 text-red-600">{formError}</p>}

      <div className="mt-6 flex gap-3">
        {step > 1 && (
          <button onClick={() => setStep(step - 1)} className="rounded-full border border-black/10 px-6 py-3 font-bold">
            Back
          </button>
        )}
        <button onClick={next} className="flex-1 rounded-full bg-accent px-6 py-3 text-lg font-bold text-white">
          {step === 4 ? `Create ${childName}'s free preview ✨` : "Next →"}
        </button>
      </div>
    </div>
  );
}
