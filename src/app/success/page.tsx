import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import ClearDrafts from "@/components/ClearDrafts";
import SupportEmail from "@/components/SupportEmail";
import { getStory } from "@/lib/stories";
import { stripe } from "@/lib/stripe";

export const metadata: Metadata = { title: "Your movie is in production", robots: { index: false } };

async function OrderSummary({ searchParams }: { searchParams: Promise<{ session_id?: string }> }) {
  const id = (await searchParams).session_id;
  if (!id || !/^cs_[A-Za-z0-9_]+$/.test(id) || !process.env.STRIPE_SECRET_KEY) return null;
  const s = await stripe()
    .checkout.sessions.retrieve(id)
    .catch(() => null);
  if (!s || s.payment_status !== "paid") return null;
  const m = s.metadata ?? {};
  const story = getStory(m.story ?? "");
  return (
    <div className="mt-6 rounded-2xl bg-orange-50 p-4 text-left">
      <p className="font-extrabold">
        {story?.cover} {story?.title ?? "Your movie"} starring {m.child_name}
      </p>
      <p className="mt-1 text-sm text-muted">
        {m.offer === "pack3" ? "3-movie pack" : "1 movie"} · Paid {((s.amount_total ?? 0) / 100).toFixed(2)}{" "}
        {s.currency?.toUpperCase()} · Updates go to {s.customer_details?.email ?? s.customer_email}
      </p>
      {m.offer === "pack3" && (
        <p className="mt-2 text-sm font-bold">Reply to your confirmation email with the 2 other stories you&apos;d like.</p>
      )}
    </div>
  );
}

export default function Success(props: PageProps<"/success">) {
  return (
    <div className="mx-auto max-w-xl px-4 py-14 text-center">
      <ClearDrafts />
      <div className="card relative overflow-hidden p-8 sm:p-10">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex justify-around text-2xl">
          {["🎉", "⭐", "🎊", "✨", "🎈"].map((e, i) => (
            <span key={i} className="animate-float" style={{ animationDelay: `${i * 0.4}s` }}>
              {e}
            </span>
          ))}
        </div>
        <p className="mt-6 text-6xl">🎬</p>
        <h1 className="mt-4 font-display text-3xl font-bold sm:text-4xl">Your movie is in production!</h1>
        <p className="mt-3 text-lg text-muted">Thank you! Our studio has started on your movie.</p>
        <Suspense fallback={null}>
          <OrderSummary searchParams={props.searchParams as Promise<{ session_id?: string }>} />
        </Suspense>
        <ol className="mt-6 space-y-3 text-left">
          <li className="flex gap-3">
            <span className="text-xl">📩</span>
            <span>A receipt is on its way to your inbox (check Promotions or Spam too).</span>
          </li>
          <li className="flex gap-3">
            <span className="text-xl">🎨</span>
            <span>We animate, narrate and score the movie.</span>
          </li>
          <li className="flex gap-3">
            <span className="text-xl">🍿</span>
            <span>Within 48 hours you get a private viewing link and a download.</span>
          </li>
        </ol>
        <p className="mt-6 text-sm text-muted">
          Questions or a change? Email{" "}
          <span className="underline">
            <SupportEmail fallback="us by replying to your confirmation email" />
          </span>
          .
        </p>
        <Link href="/" className="btn btn-primary mt-6">
          Back to the stories
        </Link>
      </div>
    </div>
  );
}
