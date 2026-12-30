"use client";
/* eslint-disable @next/next/no-img-element -- signed, short-lived addresses: nothing for the image optimizer to cache */

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import FindOrder from "@/components/FindOrder";
import type { FamilyItem } from "@/lib/family";

type View = { is: "loading" } | { is: "out"; note: string } | { is: "error" } | { is: "in"; items: FamilyItem[] };

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

async function load(): Promise<View> {
  const r = await fetch("/api/family", { cache: "no-store" }).catch(() => null);
  if (r?.status === 401) return { is: "out", note: "" };
  const data = r?.ok ? ((await r.json().catch(() => null)) as { items: FamilyItem[] } | null) : null;
  return data ? { is: "in", items: data.items } : { is: "error" };
}

export default function MyMovies() {
  const link = useSearchParams().get("k") ?? "";
  const router = useRouter();
  const [view, setView] = useState<View>({ is: "loading" });
  const [busy, setBusy] = useState(false);
  const [stillIn, setStillIn] = useState(false);

  useEffect(() => {
    if (link) return; // an emailed link: signs in only when the family presses the button
    let on = true;
    // After a link that didn't work, its explanation stays, unless this browser was signed in all along.
    void load().then((v) => on && setView((cur) => (cur.is === "out" && v.is !== "in" ? cur : v)));
    return () => {
      on = false;
    };
  }, [link]);

  const open = async () => {
    setBusy(true);
    const r = await fetch("/api/family/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ k: link }) }).catch(() => null);
    const next = r?.ok ? await load() : null;
    if (!r || r.status >= 500) return setBusy(false); // the link is still good: the button can be pressed again
    const data = r.ok ? null : ((await r.json().catch(() => null)) as { error?: string } | null);
    setView(next ?? { is: "out", note: data?.error ?? "Please ask for a new link below." });
    setBusy(false);
    router.replace("/family"); // the used link doesn't stay in the address bar or the history
  };

  const leave = async () => {
    setBusy(true);
    const r = await fetch("/api/family", { method: "DELETE" }).catch(() => null);
    setBusy(false);
    // Never "signed out" on a guess: on a shared device the next person would open the page and see the movies.
    setStillIn(!r?.ok);
    if (r?.ok) setView({ is: "out", note: "You're signed out on this device." });
  };

  if (link && view.is === "loading")
    return (
      <div className="card mx-auto mt-6 max-w-md p-6 text-center">
        <p className="font-extrabold">Your movies are ready to open on this device.</p>
        <button type="button" onClick={open} disabled={busy} className="btn btn-primary mt-4 w-full text-lg disabled:opacity-60">
          {busy ? "Opening…" : "Open my movies"}
        </button>
        <p className="mt-3 text-sm text-muted">On a shared computer, sign out when you&apos;re done.</p>
      </div>
    );
  if (view.is === "loading") return <p className="mt-6 text-muted">Loading…</p>;
  if (view.is === "error")
    return (
      <div className="card mt-6 p-6 text-center">
        <p className="font-extrabold">We couldn&apos;t load your movies.</p>
        <button type="button" onClick={() => void load().then(setView)} className="btn btn-ghost mt-4">
          Try again
        </button>
      </div>
    );
  if (view.is === "out")
    return (
      <div className="mx-auto mt-6 max-w-md text-center">
        {view.note && (
          <p role="status" className="mb-4 rounded-2xl bg-amber-50 p-4 font-bold text-amber-900">
            {view.note}
          </p>
        )}
        <p className="text-muted">
          Everything you ordered, in one place. Type the email address you ordered with and we&apos;ll send it a private link. No password needed.
        </p>
        <div className="card mt-6 p-6">
          <FindOrder button="Email me my link" />
        </div>
      </div>
    );
  return (
    <div className="mt-6 grid gap-6">
      {!view.items.length && <p className="card p-6 text-center font-extrabold">There are no orders here any more.</p>}
      {view.items.map((x) => (
        <article key={x.number} className="card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-2xl font-bold">{x.title}</h2>
              <p className="mt-1 text-sm text-muted">
                {x.child && (x.kind === "gift" ? `For ${x.child} · ` : `Starring ${x.child} · `)}
                {day(x.at)} · <span className="whitespace-nowrap">{x.number}</span>
              </p>
            </div>
            {x.watch ? (
              <Link href={x.watch} className="btn btn-primary">
                ▶ Watch the movie
              </Link>
            ) : (
              <Link href={x.card || x.status} className="btn btn-ghost">
                {x.card ? "Open the gift card" : "See its progress"}
              </Link>
            )}
          </div>
          {x.code && (
            <p className="mt-4 rounded-2xl bg-emerald-50 p-3 text-sm font-bold text-emerald-900">
              {x.code.left === 1 ? "1 more movie" : `${x.code.left} more movies`} in your pack. Your code: <span className="font-mono">{x.code.value}</span>
            </p>
          )}
          {x.pictures.length > 0 && (
            <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {x.pictures.map((p, i) => (
                <li key={p.url}>
                  <img src={p.url} alt={`Picture ${i + 1} from ${x.title}`} loading="lazy" className="aspect-video w-full rounded-xl object-cover" />
                  <a href={p.save} className="mt-1 inline-flex min-h-11 items-center text-sm font-bold underline">
                    Save picture {i + 1}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </article>
      ))}
      {stillIn && (
        <p role="alert" className="text-center text-sm font-bold text-accent">
          We couldn&apos;t sign you out, so this device can still open your movies. Please try again.
        </p>
      )}
      <button type="button" onClick={leave} disabled={busy} className="mx-auto min-h-11 text-sm font-bold text-muted underline disabled:opacity-60">
        Sign out on this device
      </button>
    </div>
  );
}
