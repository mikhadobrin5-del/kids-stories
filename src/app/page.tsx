import Link from "next/link";
import { OFFERS, formatUsd } from "@/lib/offers";
import { STORIES } from "@/lib/stories";

export default function Home() {
  return (
    <div className="mx-auto max-w-5xl px-4">
      <section className="py-12 text-center sm:py-20">
        <p className="mb-3 text-sm font-bold uppercase tracking-widest text-accent">One photo · free preview</p>
        <h1 className="mx-auto max-w-3xl text-4xl font-extrabold leading-tight sm:text-6xl">
          Your child, the hero of their own animated movie
        </h1>
        <p className="mx-auto mt-5 max-w-xl text-lg text-muted">
          Pick an adventure, add one photo, and see your child in the story before you pay. The gift they&apos;ll
          shout &ldquo;That&apos;s me!&rdquo; at.
        </p>
        <Link
          href="#stories"
          className="mt-8 inline-block rounded-full bg-accent px-8 py-4 text-lg font-bold text-white shadow-lg shadow-accent/30"
        >
          Choose their adventure
        </Link>
        <p className="mt-4 text-sm text-muted">
          From {formatUsd(OFFERS.single.priceCents)} · {OFFERS.pack3.label} for {formatUsd(OFFERS.pack3.priceCents)} ·
          Love it or your money back
        </p>
      </section>

      <section id="stories" className="scroll-mt-8 py-8">
        <h2 className="mb-6 text-center text-3xl font-extrabold">Which world will they star in?</h2>
        <div className="grid gap-5 sm:grid-cols-3">
          {STORIES.map((s) => (
            <Link
              key={s.slug}
              href={`/create/${s.slug}`}
              className="group rounded-3xl border border-black/5 bg-white p-6 shadow-sm transition hover:-translate-y-1 hover:shadow-md"
            >
              <div className="mb-4 flex aspect-video items-center justify-center rounded-2xl bg-gradient-to-br from-amber-100 to-rose-100 text-6xl">
                {s.cover}
              </div>
              <h3 className="text-xl font-extrabold">{s.title}</h3>
              <p className="mt-1 text-muted">{s.tagline}</p>
              <p className="mt-2 text-sm text-muted">Ages {s.ages}</p>
              <span className="mt-4 inline-block font-bold text-accent group-hover:underline">Create their preview →</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="py-16">
        <h2 className="mb-8 text-center text-3xl font-extrabold">From one photo to their own movie</h2>
        <ol className="grid gap-5 sm:grid-cols-3">
          {[
            ["Pick an adventure", "Space, the ocean, or a valley of friendly dinosaurs."],
            ["Add one photo", "A clear, front-facing photo of your child is all it takes."],
            ["See them in the story", "Get a free preview in about two minutes. Pay only if you love it."],
          ].map(([t, d], i) => (
            <li key={t} className="rounded-3xl bg-white p-6 shadow-sm">
              <span className="text-3xl font-extrabold text-accent">{i + 1}</span>
              <h3 className="mt-2 text-lg font-extrabold">{t}</h3>
              <p className="mt-1 text-muted">{d}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="mb-16 rounded-3xl bg-white p-8 shadow-sm">
        <h2 className="text-2xl font-extrabold">Your child&apos;s photo stays private</h2>
        <ul className="mt-4 space-y-2 text-muted">
          <li>🔒 Used only to make your child&apos;s movie. Never shared, never sold, never used to train AI.</li>
          <li>🗑️ The original photo is deleted automatically within 30 days. Want it gone sooner? Just email us.</li>
          <li>👪 Only a parent, grandparent or guardian with permission may upload a child&apos;s photo.</li>
        </ul>
      </section>
    </div>
  );
}
