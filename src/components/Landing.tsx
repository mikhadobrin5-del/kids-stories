import Link from "next/link";
import PackPrice from "@/components/PackPrice";
import SampleMovie from "@/components/SampleMovie";
import StickyCta from "@/components/StickyCta";
import { GIFTS_ENABLED, MOVIE, MOVIE_POINTS, MY_ORDERS, OFFERS, PACK_ENABLED, usd } from "@/lib/offers";
import { CLOSED_NOTE } from "@/lib/sales";
import { siteFile, siteSample } from "@/lib/site-files";
import { STORIES, type Story } from "@/lib/stories";

// The landing page (audit task 09, section 03): one main button, the promise in two or three lines, the price and the
// guarantee next to it, the child's face above the fold on a phone. The general page offers all four worlds; a
// story's own page (for ads) leads with that story, so the headline, the first picture and the story match.

const PRICE = usd(OFFERS.single.priceCents);

const steps = (open: boolean) => [
  {
    icon: "📸",
    title: "Add one photo",
    text: "Pick a story and add one clear photo of your child. Up to four photos make the likeness even better. No account needed.",
  },
  {
    icon: "✨",
    title: "Watch the free preview",
    text: "In about two minutes, see your child as the hero, scenes from the story and a short trailer.",
  },
  {
    icon: "🍿",
    title: "Get the full movie",
    text: open
      ? `Love it? Order the narrated movie (${MOVIE.length.toLowerCase()}) for ${PRICE}, delivered within ${MOVIE.deliveryHours} hours.`
      : `Ordering opens soon: the narrated movie (${MOVIE.length.toLowerCase()}) for ${PRICE}, delivered within ${MOVIE.deliveryHours} hours.`,
  },
];

const FAQ = [
  [
    "How long does the free preview take?",
    "About two minutes. You'll see your child's character, scenes from the story and a short trailer you can save and share.",
  ],
  [
    "What kind of photo works best?",
    "One recent photo in good light, with the face clearly visible, is enough to start: nothing covering the face (no sunglasses or hats) and only your child in the picture. Adding a smile, a slightly turned head and a head-to-toe photo (up to four) improves the likeness.",
  ],
  [
    "What do I get when I order?",
    `A personalized animated movie starring your child: ${MOVIE.length.toLowerCase()}, ${MOVIE.scenes.toLowerCase()}, ${MOVIE.voice.toLowerCase()}, with original music. It arrives by email within ${MOVIE.deliveryHours} hours as an ${MOVIE.format.replace("+", "and a")}. One payment of ${PRICE}, no subscription.`,
  ],
  [
    "What if we don't love it?",
    `Tell us within ${MOVIE.refundDays} days of delivery. We'll make it right, or refund you in full. No awkward questions.`,
  ],
  ...(PACK_ENABLED
    ? [
        [
          "How does the 3-movie pack work?",
          "Order once and you have three movies. With the first one you get a pack code for two more: make the free preview of any story (for the same child or a sibling) and enter the code on the order step. No emails back and forth. The code is valid for 12 months, and we remind you a month before it ends.",
        ] as const,
      ]
    : []),
  [
    "Is my child's photo safe?",
    "Yes. It's used only to make your child's preview and movie, and shared only with the services that make it. We never sell or publish it and don't use it to train AI. Preview photos are deleted automatically within 31 days, and you can delete them yourself at any time on the preview page. If you order, they're kept with your movie for up to 12 months unless you ask us to erase them sooner.",
  ],
  [
    "I already ordered. Where's my movie?",
    "It arrives by email. If you can't find it, use Find my order: we'll send the link again to the email address you ordered with.",
  ],
] as const;

function Poster({ story, className = "", main = false }: { story: Story; className?: string; main?: boolean }) {
  return (
    <div
      className={`overflow-hidden rounded-[1.75rem] bg-gradient-to-br ${story.theme} p-2.5 shadow-2xl shadow-black/20 ring-4 ring-white ${className}`}
    >
      <div className="relative grid aspect-[3/4] place-items-center overflow-hidden rounded-2xl bg-white/10">
        {story.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={siteFile(story.image)}
            alt={main ? `${story.title}: a child as the hero` : ""}
            width={600}
            height={800}
            fetchPriority={main ? "high" : "low"}
            loading={main ? "eager" : "lazy"}
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <span className="text-7xl drop-shadow-lg sm:text-8xl">{story.cover}</span>
        )}
      </div>
      <p className="mt-1.5 truncate text-center font-display text-sm font-bold text-white">{story.title}</p>
    </div>
  );
}

function StoryCard({ s }: { s: Story }) {
  return (
    <Link
      href={`/create/${s.slug}`}
      className="card group overflow-hidden transition duration-300 hover:-translate-y-1 hover:shadow-xl active:scale-[0.99]"
    >
      <div className={`relative grid place-items-center overflow-hidden bg-gradient-to-br ${s.theme} ${s.image ? "aspect-[4/5]" : "aspect-[16/10]"}`}>
        {s.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={siteFile(s.image)}
            alt={`${s.title}: a child as the hero`}
            width={600}
            height={750}
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover transition duration-500 group-hover:scale-105"
          />
        ) : (
          <span className="text-7xl drop-shadow-xl transition duration-300 group-hover:scale-110">{s.cover}</span>
        )}
      </div>
      <div className="p-5">
        <h3 className="font-display text-xl font-bold">{s.title}</h3>
        <p className="mt-1 text-muted">{s.tagline}</p>
        <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs font-extrabold text-muted" aria-label="About this movie">
          <li>⏱️ {MOVIE.length}</li>
          <li>🎬 {s.scenes.length} scenes</li>
          <li>🎙️ Narrated with their name</li>
          <li>🧒 {MOVIE.ages}</li>
        </ul>
        <span className="btn btn-primary mt-4 w-full">Create their free preview →</span>
      </div>
    </Link>
  );
}

/** The hero's three posters: two evergreen stories, and in front the season's story once its poster is painted. */
function heroStack(): Story[] {
  const by = (slug: string) => STORIES.find((s) => s.slug === slug && s.image);
  const front = by("new-year-countdown") ?? by("christmas-helper");
  return [by("space-explorer"), by("ocean-quest"), front].filter((s): s is Story => !!s);
}

export default function Landing({ open, story }: { open: boolean; story?: Story }) {
  const demo = siteSample();
  const start = story ? `/create/${story.slug}` : "#stories";
  const others = story ? STORIES.filter((s) => s.slug !== story.slug) : STORIES;
  const stack = story ? [] : heroStack();
  return (
    <>
      {/* HERO: on a phone the poster comes first, so the child's face is on screen with the headline and the button. */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_50%_at_15%_10%,#ffe1d3_0%,transparent_70%),radial-gradient(50%_45%_at_90%_20%,#ffd6ea_0%,transparent_70%),radial-gradient(60%_60%_at_60%_100%,#e9e2ff_0%,transparent_70%)]"
        />
        <div className="relative mx-auto grid max-w-6xl items-center gap-6 px-4 pt-5 pb-12 sm:gap-10 sm:pt-14 lg:grid-cols-[1.1fr_1fr] lg:pb-24 max-sm:[@media(max-height:600px)]:gap-5 max-sm:[@media(max-height:600px)]:pt-2">
          <div
            className="relative mx-auto h-[230px] w-full max-w-[420px] sm:h-[400px] lg:order-2 max-sm:[@media(min-height:601px)_and_(max-height:720px)]:h-[150px] max-sm:[@media(max-height:600px)]:h-[120px]"
            aria-hidden={!story}
          >
            {story ? (
              <div className="absolute top-0 left-1/2 aspect-[30/44] h-full min-w-0 -translate-x-1/2">
                <Poster story={story} main className="w-full" />
              </div>
            ) : (
              // Sized by the box's height, so a short screen gets smaller posters instead of posters over the headline.
              stack.map((s, i) => (
                <div
                  key={s.slug}
                  className={`absolute aspect-[30/44] min-w-0 ${["top-[4%] left-1/2 h-[88%] -translate-x-[105%] -rotate-6", "top-0 left-1/2 h-[88%] translate-x-[5%] rotate-6", "top-[8%] left-1/2 z-10 h-[92%] -translate-x-1/2"][i]}`}
                >
                  <Poster story={s} main={i === 2} className="w-full animate-float" />
                </div>
              ))
            )}
            <div className="absolute -bottom-4 left-1/2 z-20 -translate-x-1/2 animate-pop rounded-full bg-white px-4 py-1.5 text-sm font-extrabold whitespace-nowrap shadow-lg sm:-bottom-7 sm:py-2">
              ⭐ Starring: <span className="text-gradient">your child</span>
            </div>
          </div>

          <div className="text-center lg:order-1 lg:text-left">
            <p className="hidden items-center gap-2 rounded-full bg-white/80 px-3 py-1 text-xs font-extrabold tracking-wider text-accent uppercase shadow-sm sm:inline-flex">
              <span className="animate-twinkle">✨</span> One photo · Free preview
            </p>
            <h1 className="mt-4 font-display text-[2.15rem] leading-[1.05] font-bold tracking-tight min-[375px]:text-[2.4rem] sm:mt-4 sm:text-6xl">
              One photo.{" "}
              <span className="whitespace-nowrap">
                One little <span className="text-gradient">hero</span>.
              </span>
            </h1>
            <p className="mx-auto mt-2 max-w-xl font-display text-xl font-semibold text-balance text-foreground/80 sm:text-2xl lg:mx-0">
              Watch your child step into {story ? story.world : "their own animated movie"}.
            </p>
            <p className="mx-auto mt-3 max-w-xl text-balance text-muted sm:text-lg lg:mx-0">
              A free preview from one photo. No card needed.{" "}
              {open ? (
                <>
                  The full movie is <strong className="text-foreground">{PRICE}</strong>, paid once.
                </>
              ) : (
                <>
                  Ordering opens soon: the full movie will be <strong className="text-foreground">{PRICE}</strong>, paid once.
                </>
              )}
            </p>
            <div className="mt-5 flex flex-col items-center gap-3 sm:mt-7 sm:flex-row sm:justify-center lg:justify-start">
              <Link id="hero-cta" href={start} className="btn btn-primary w-full px-8 text-lg sm:w-auto">
                Create my free preview →
              </Link>
              {demo && (
                <Link href="#sample" className="inline-flex min-h-11 items-center font-bold text-accent underline underline-offset-4">
                  ▶ Watch a real movie sample
                </Link>
              )}
            </div>
            <p className="mt-3 text-xs font-bold text-muted">
              For parents and authorized adults ·{" "}
              <Link href="/privacy" className="underline underline-offset-2 hover:text-foreground">
                Photo privacy
              </Link>{" "}
              ·{" "}
              <Link href="/terms#refunds" className="underline underline-offset-2 hover:text-foreground">
                <span className="whitespace-nowrap">{MOVIE.refundDays}-day refund policy</span>
              </Link>
            </p>
          </div>
        </div>
      </section>

      {/* STORIES (on a story's page: the other worlds, further down) */}
      {!story && (
        <section id="stories" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-12">
          <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">Which world will they star in?</h2>
          <p className="mt-2 text-center text-muted">Tap a story to start the free preview.</p>
          <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {STORIES.map((s) => (
              <StoryCard key={s.slug} s={s} />
            ))}
          </div>
        </section>
      )}

      {/* HOW IT WORKS */}
      <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">Three steps to their own movie</h2>
        <ol className="mt-8 grid gap-4 sm:grid-cols-3">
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

      {/* A REAL PAID MOVIE (only with a family's permission; hidden until the owner sets one) */}
      {demo && (
        <section id="sample" className="mx-auto max-w-4xl scroll-mt-20 px-4 py-10">
          <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">A real movie, made from family photos</h2>
          <p className="mt-2 text-center text-muted">Shared with the family&apos;s permission. Sound is off until you tap.</p>
          <div className="mt-6">
            <SampleMovie sample={demo} title="A sample of a finished movie" />
          </div>
        </section>
      )}

      {/* WHAT'S INCLUDED */}
      <section id="pricing" className="mx-auto max-w-4xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">What you get for {PRICE}</h2>
        <p className="mt-2 text-center text-muted">The preview is always free. Pay only when you want the full movie.</p>
        {!open && <p className="mx-auto mt-5 max-w-xl rounded-2xl bg-amber-50 p-4 text-center font-bold text-amber-900">🎟️ {CLOSED_NOTE}</p>}
        <div className={`mx-auto mt-8 grid gap-5 ${PACK_ENABLED ? "sm:grid-cols-2" : "max-w-md"}`}>
          <div className="card p-7">
            <p className="font-display text-xl font-bold">One movie</p>
            <p className="mt-2 font-display text-5xl font-bold">
              {PRICE} <span className="text-base font-extrabold text-muted">once</span>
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
                <PackPrice />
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
      </section>

      {/* PRIVACY AND REFUNDS */}
      <section className="mx-auto max-w-6xl px-4 py-10">
        <div className="card grid gap-6 bg-gradient-to-br from-white to-violet-50 p-7 sm:grid-cols-[auto_1fr] sm:p-10">
          <span className="text-5xl">🛡️</span>
          <div>
            <h2 className="font-display text-2xl font-bold sm:text-3xl">Your child&apos;s photo stays private</h2>
            <ul className="mt-4 grid gap-3 text-muted sm:grid-cols-2 lg:grid-cols-4">
              <li>
                🔒 Used only to make your child&apos;s movie and shared only with the services that make it. Never sold, never published, not used to
                train AI.
              </li>
              <li>
                🗑️ Preview photos are deleted automatically within 31 days, or right away from the preview page. Ordered movies are kept up to 12
                months, or erased sooner on request.
              </li>
              <li>👪 Only a parent, grandparent or guardian, or someone with their permission, may upload.</li>
              <li>💛 Not happy? Within {MOVIE.refundDays} days of delivery we fix the movie or refund you in full.</li>
            </ul>
            <p className="mt-4 flex flex-wrap gap-x-5 gap-y-2 font-bold text-accent">
              <Link href="/privacy" className="underline">
                Read our privacy policy
              </Link>
              <Link href="/terms#refunds" className="underline">
                Refund policy
              </Link>
            </p>
          </div>
        </div>
      </section>

      {/* FAQ AND ORDER LOOKUP */}
      <section id="faq" className="mx-auto max-w-3xl scroll-mt-20 px-4 py-14">
        <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">Questions parents ask</h2>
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
        <div className="card mt-6 flex flex-col items-center justify-between gap-3 p-5 text-center sm:flex-row sm:text-left">
          <p className="font-extrabold">Already ordered a movie?</p>
          <Link href={MY_ORDERS.href} className="btn btn-ghost w-full sm:w-auto">
            {MY_ORDERS.label}
          </Link>
        </div>
        {GIFTS_ENABLED && open && (
          <div className="card mt-3 flex flex-col items-center justify-between gap-3 p-5 text-center sm:flex-row sm:text-left">
            <p className="font-extrabold">🎁 Want to give one to another family?</p>
            <Link href="/gift" className="btn btn-ghost w-full sm:w-auto">
              Give it as a gift
            </Link>
          </div>
        )}
      </section>

      {/* OTHER WORLDS (a story's own page) */}
      {story && (
        <section id="stories" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-12">
          <h2 className="text-center font-display text-3xl font-bold text-balance sm:text-4xl">Or pick another world</h2>
          <div className="mt-8 grid gap-5 sm:grid-cols-3">
            {others.map((s) => (
              <StoryCard key={s.slug} s={s} />
            ))}
          </div>
        </section>
      )}

      {/* FINAL CTA */}
      <section id="final-cta" className="mx-auto max-w-6xl px-4 pb-16">
        <div className="relative overflow-hidden rounded-[2rem] bg-gradient-to-br from-indigo-600 via-violet-600 to-fuchsia-500 px-6 py-12 text-center text-white sm:py-16">
          <span aria-hidden className="absolute top-6 left-8 animate-twinkle text-2xl">
            ⭐
          </span>
          <span aria-hidden className="absolute right-10 bottom-8 animate-twinkle text-2xl [animation-delay:1s]">
            ✨
          </span>
          <h2 className="font-display text-3xl font-bold sm:text-5xl">Ready to see them in the story?</h2>
          <p className="mx-auto mt-3 max-w-md text-white/80">It takes one photo and about two minutes. The preview is free.</p>
          <Link href={start} className="btn mt-7 bg-white px-8 text-lg text-foreground shadow-xl">
            Create my free preview →
          </Link>
        </div>
      </section>

      <StickyCta
        href={start}
        label="Create my free preview ✨"
        watch={story ? ["hero-cta", "final-cta", "site-footer"] : ["hero-cta", "stories", "final-cta", "site-footer"]}
      />
    </>
  );
}
