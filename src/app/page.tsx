import Link from "next/link";
import { MOVIE, MOVIE_POINTS, OFFERS, PACK_ENABLED, perMovie, usd } from "@/lib/offers";
import { CLOSED_NOTE, sales } from "@/lib/sales";
import { STORIES } from "@/lib/stories";

const steps = (open: boolean) => [
  { icon: "🗺️", title: "Pick an adventure", text: "Christmas with Santa, space, the deep blue sea, or a valley of friendly dinosaurs." },
  { icon: "📸", title: "Add a few photos", text: "A close-up, a smile and a full-length photo give the best likeness. No account needed." },
  { icon: "✨", title: "Meet the hero", text: "In about two minutes, see your child as the hero, the movie's scenes and a trailer." },
  {
    icon: "🍿",
    title: "Get the full movie",
    text: open
      ? `Love it? Order the narrated movie (${MOVIE.length.toLowerCase()}) for ${usd(OFFERS.single.priceCents)}, delivered within ${MOVIE.deliveryHours} hours.`
      : `Ordering opens soon: the narrated movie (${MOVIE.length.toLowerCase()}) for ${usd(OFFERS.single.priceCents)}, delivered within ${MOVIE.deliveryHours} hours.`,
  },
];

const FAQ = [
  [
    "How long does the free preview take?",
    "About two minutes. You'll see your child's character, five scenes from the story and a short trailer you can save and share.",
  ],
  [
    "What kind of photo works best?",
    "Three or four recent photos in good light: a close-up of the face, a smile, the head turned a little, and one head to toe. Nothing covering the face (no sunglasses or hats), and only your child in the picture. One photo works too.",
  ],
  [
    "What do I get when I order?",
    `A personalized animated movie starring your child: ${MOVIE.length.toLowerCase()}, ${MOVIE.scenes.toLowerCase()}, ${MOVIE.voice.toLowerCase()}, with original music. It arrives by email within ${MOVIE.deliveryHours} hours as an ${MOVIE.format.replace("+", "and a")}. One payment of ${usd(OFFERS.single.priceCents)}, no subscription.`,
  ],
  [
    "What if we don't love it?",
    "Tell us within 14 days of delivery. We'll make it right, or refund you in full. No awkward questions.",
  ],
  ...(PACK_ENABLED
    ? [
        [
          "How does the 3-movie pack work?",
          "Order once and you have three movies. After checkout, simply reply to the confirmation email with the two other stories you'd like (for the same child or a sibling).",
        ] as const,
      ]
    : []),
  [
    "Is my child's photo safe?",
    "Yes. It's used only to make your child's preview and movie, and shared only with the services that make it. We never sell or publish it and don't use it to train AI. Preview photos are deleted automatically within 31 days, and you can delete them yourself at any time on the preview page. If you order, they're kept with your movie for up to 12 months unless you ask us to erase them sooner.",
  ],
] as const;

export default function Home() {
  const open = sales().open;
  return (
    <>
      {/* HERO */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_15%_10%,#ffe1d3_0%,transparent_70%),radial-gradient(50%_45%_at_90%_20%,#ffd6ea_0%,transparent_70%),radial-gradient(60%_60%_at_60%_100%,#e9e2ff_0%,transparent_70%)]"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-4 pt-10 pb-14 sm:pt-16 lg:grid-cols-[1.1fr_1fr] lg:pb-24">
          <div className="text-center lg:text-left">
            <p className="inline-flex items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-extrabold tracking-wider text-accent uppercase shadow-sm">
              <span className="animate-twinkle">✨</span> A few photos · Free preview
            </p>
            <h1 className="mt-4 font-display text-[2.6rem] leading-[1.05] font-bold tracking-tight sm:text-6xl">
              Your child, the <span className="text-gradient">hero</span> of their own animated movie
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-lg text-muted lg:mx-0">
              Pick an adventure, add a few photos, and watch your child step into the story before you pay. The gift
              they&apos;ll shout <strong className="text-foreground">&ldquo;That&apos;s me!&rdquo;</strong> at.
            </p>
            <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center lg:justify-start">
              <Link href="#stories" className="btn btn-primary w-full px-8 text-lg sm:w-auto">
                Create a free preview →
              </Link>
              <Link href="#how" className="btn btn-ghost w-full sm:w-auto">
                How it works
              </Link>
            </div>
            <ul className="mt-7 flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm font-bold text-muted lg:justify-start">
              <li>⏱️ Preview in ~2 min</li>
              <li>{open ? "💳 Pay only if you love it" : "🎟️ Ordering opens soon"}</li>
              <li>🔒 Photo auto-deleted</li>
            </ul>
          </div>

          {/* Poster stack */}
          <div className="relative mx-auto h-[330px] w-full max-w-[420px] sm:h-[400px]" aria-hidden>
            {[STORIES[1], STORIES[2], STORIES[0]].map((s, i) => {
              const pos = [
                "left-0 top-6 -rotate-6 [--r:-6deg]",
                "right-0 top-0 rotate-6 [--r:6deg]",
                "left-1/2 top-16 -translate-x-1/2 z-10",
              ][i];
              return (
                <div
                  key={s.slug}
                  className={`absolute ${pos} w-[56%] animate-float overflow-hidden rounded-[1.75rem] bg-gradient-to-br ${s.theme} p-3 shadow-2xl shadow-black/20 ring-4 ring-white`}
                  style={{ animationDelay: `${i * 0.8}s` }}
                >
                  <div className="relative grid aspect-[3/4] place-items-center overflow-hidden rounded-2xl bg-white/10">
                    {s.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={s.image} alt="" className="absolute inset-0 h-full w-full object-cover" />
                    ) : (
                      <span className="text-7xl drop-shadow-lg sm:text-8xl">{s.cover}</span>
                    )}
                    {s.sparkles.slice(0, s.image ? 0 : 3).map((e, j) => (
                      <span
                        key={j}
                        className="absolute animate-twinkle text-xl"
                        style={{ left: `${[12, 74, 20][j]}%`, top: `${[10, 18, 76][j]}%`, animationDelay: `${j * 0.6}s` }}
                      >
                        {e}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 truncate text-center font-display text-sm font-bold text-white">{s.title}</p>
                </div>
              );
            })}
            <div className="absolute -bottom-7 left-1/2 z-20 -translate-x-1/2 animate-pop rounded-full bg-white px-4 py-2 text-sm font-extrabold whitespace-nowrap shadow-lg">
              ⭐ Starring: <span className="text-gradient">your child</span>
            </div>
          </div>
        </div>
      </section>

      {/* STORIES */}
      <section id="stories" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-12">
        <h2 className="text-center font-display text-3xl font-bold sm:text-4xl">Which world will they star in?</h2>
        <p className="mt-2 text-center text-muted">Tap a story to start the free preview.</p>
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {STORIES.map((s) => (
            <Link
              key={s.slug}
              href={`/create/${s.slug}`}
              className="card group overflow-hidden transition duration-300 hover:-translate-y-1 hover:shadow-xl active:scale-[0.99]"
            >
              <div
                className={`relative grid place-items-center overflow-hidden bg-gradient-to-br ${s.theme} ${s.image ? "aspect-[4/5]" : "aspect-[16/10]"}`}
              >
                {s.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={s.image}
                    alt={`${s.title}: a child as the hero`}
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105"
                  />
                ) : (
                  <span className="text-7xl drop-shadow-xl transition duration-300 group-hover:scale-110">{s.cover}</span>
                )}
                {s.sparkles.slice(0, s.image ? 0 : 4).map((e, j) => (
                  <span
                    key={j}
                    className="absolute animate-twinkle text-lg"
                    style={{ left: `${[8, 82, 14, 76][j]}%`, top: `${[14, 12, 72, 70][j]}%`, animationDelay: `${j * 0.5}s` }}
                  >
                    {e}
                  </span>
                ))}
              </div>
              <div className="p-5">
                <h3 className="font-display text-xl font-bold">{s.title}</h3>
                <p className="mt-1 text-muted">{s.tagline}</p>
                <span className="btn btn-primary mt-4 w-full">Create their free preview →</span>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold sm:text-4xl">From a few photos to their own movie</h2>
        <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {steps(open).map((s, i) => (
            <li key={s.title} className="card relative p-6">
              <span className="absolute top-4 right-5 font-display text-4xl font-bold text-black/5">{i + 1}</span>
              <span className="grid h-12 w-12 place-items-center rounded-2xl bg-orange-50 text-2xl">{s.icon}</span>
              <h3 className="mt-3 font-display text-lg font-bold">{s.title}</h3>
              <p className="mt-1 text-muted">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* PRICING */}
      <section id="pricing" className="mx-auto max-w-4xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold sm:text-4xl">Simple pricing</h2>
        <p className="mt-2 text-center text-muted">The preview is always free. Pay only when you want the full movie.</p>
        {!open && (
          <p className="mx-auto mt-5 max-w-xl rounded-2xl bg-amber-50 p-4 text-center font-bold text-amber-900">🎟️ {CLOSED_NOTE}</p>
        )}
        <div className={`mx-auto mt-8 grid gap-5 ${PACK_ENABLED ? "sm:grid-cols-2" : "max-w-md"}`}>
          <div className="card p-7">
            <p className="font-display text-xl font-bold">One movie</p>
            <p className="mt-2 font-display text-5xl font-bold">
              {usd(OFFERS.single.priceCents)} <span className="text-base font-extrabold text-muted">once</span>
            </p>
            <ul className="mt-5 space-y-2 text-muted">
              {MOVIE_POINTS.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-muted">One-time payment in US dollars. No subscription.</p>
          </div>
          {PACK_ENABLED && (
            <div className="card relative p-7 ring-2 ring-accent">
              <span className="absolute -top-3 right-6 rounded-full bg-gradient-to-r from-accent to-accent-2 px-3 py-1 text-xs font-extrabold text-white">
                BEST VALUE
              </span>
              <p className="font-display text-xl font-bold">3-movie pack</p>
              <p className="mt-2 font-display text-5xl font-bold">
                {usd(OFFERS.pack3.priceCents)}{" "}
                <span className="text-base font-extrabold text-accent">{perMovie("pack3")} per movie</span>
              </p>
              <ul className="mt-5 space-y-2 text-muted">
                <li>✅ Everything in one movie, three times</li>
                <li>✅ Any 3 stories, any of your kids</li>
                <li>✅ Perfect for birthdays and holidays</li>
                <li>✅ Love it or your money back</li>
              </ul>
            </div>
          )}
        </div>
        <div className="mt-8 text-center">
          <Link href="#stories" className="btn btn-primary px-8 text-lg">
            Start with a free preview
          </Link>
        </div>
      </section>

      {/* PRIVACY */}
      <section className="mx-auto max-w-6xl px-4 py-10">
        <div className="card grid gap-6 bg-gradient-to-br from-white to-violet-50 p-7 sm:grid-cols-[auto_1fr] sm:p-10">
          <span className="text-5xl">🛡️</span>
          <div>
            <h2 className="font-display text-2xl font-bold sm:text-3xl">Your child&apos;s photo stays private</h2>
            <ul className="mt-4 grid gap-3 text-muted sm:grid-cols-3">
              <li>🔒 Used only to make your child&apos;s movie and shared only with the services that make it. Never sold, never published, not used to train AI.</li>
              <li>🗑️ Preview photos are deleted automatically within 31 days, or right away from the preview page. Ordered movies are kept up to 12 months, or erased sooner on request.</li>
              <li>👪 Only a parent, grandparent or guardian, or someone with their permission, may upload.</li>
            </ul>
            <Link href="/privacy" className="mt-4 inline-block font-bold text-accent underline">
              Read our privacy policy
            </Link>
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="mx-auto max-w-3xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold sm:text-4xl">Questions parents ask</h2>
        <div className="mt-8 space-y-3">
          {FAQ.map(([q, a]) => (
            <details key={q} className="card group p-5 [&_summary::-webkit-details-marker]:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-extrabold">
                {q}
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-orange-50 text-accent transition group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="mt-3 text-muted">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* FINAL CTA */}
      <section className="mx-auto max-w-6xl px-4 pb-16">
        <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-500 px-6 py-12 text-center text-white sm:py-16">
          <span aria-hidden className="absolute top-6 left-8 animate-twinkle text-2xl">⭐</span>
          <span aria-hidden className="absolute right-10 bottom-8 animate-twinkle text-2xl [animation-delay:1s]">✨</span>
          <h2 className="font-display text-3xl font-bold sm:text-5xl">Ready to see them in the story?</h2>
          <p className="mx-auto mt-3 max-w-md text-white/80">It takes a few photos and about two minutes. The preview is free.</p>
          <Link href="#stories" className="btn mt-7 bg-white px-8 text-lg text-foreground shadow-xl">
            Create a free preview →
          </Link>
        </div>
      </section>

      {/* Sticky mobile CTA */}
      <div className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-black/5 bg-white/90 px-4 pt-3 backdrop-blur-md sm:hidden">
        <Link href="#stories" className="btn btn-primary w-full text-lg">
          Create a free preview ✨
        </Link>
      </div>
    </>
  );
}
