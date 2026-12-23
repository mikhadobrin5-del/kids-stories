import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import { Suspense } from "react";
import ClearDrafts from "@/components/ClearDrafts";
import ResendLink from "@/components/ResendLink";
import SupportEmail from "@/components/SupportEmail";
import { getStory } from "@/lib/stories";
import { flushOutbox } from "@/lib/fulfil";
import { secureOrderFiles } from "@/lib/privacy";
import { usd } from "@/lib/offers";
import { ORDER_ID, type OrderStatus, PAID, getOrder, orderNumber } from "@/lib/orders";
import { stripe } from "@/lib/stripe";

export const metadata: Metadata = { title: "Your movie is in production", robots: { index: false } };

const STATUS: Record<OrderStatus, string> = {
  checkout: "Confirming your payment…",
  payment_pending: "Waiting for your bank to confirm the payment. We'll email you as soon as it arrives.",
  payment_failed: "The payment didn't go through, so nothing was charged. You can try again from your preview.",
  paid: "Paid. Your movie is in the queue.",
  queued: "Paid. Your movie is in the queue.",
  rendering: "In production: we're animating your movie.",
  review: "In final review.",
  ready: "Ready! Check your email for the viewing link.",
  delivered: "Delivered. Check your email for the viewing link.",
  refunded: "Refunded in full.",
  cancelled: "Cancelled.",
};

const dueText = (iso: string) =>
  new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date(iso));

// Only reads the order's status from our store; payment is confirmed by the Stripe webhook, never by this page.
async function OrderSummary({ searchParams }: { searchParams: Promise<{ session_id?: string; order?: string }> }) {
  const { session_id: sessionId, order: orderParam } = await searchParams;
  let id = orderParam && ORDER_ID.test(orderParam) ? orderParam : "";
  if (!id && sessionId && /^cs_[A-Za-z0-9_]+$/.test(sessionId) && process.env.STRIPE_SECRET_KEY) {
    const s = await stripe()
      .checkout.sessions.retrieve(sessionId)
      .catch(() => null);
    id = s?.metadata?.order_id ?? "";
  }
  const order = id ? await getOrder(id).catch(() => null) : null;
  if (!order) return null;
  // Any order email still owed (e.g. the provider was down when the payment arrived) is retried after this page renders.
  if (order.outbox.some((x) => x.status === "pending" || x.status === "sending")) after(() => flushOutbox(order.id).then(() => undefined));
  // Likewise the copy of the order's files into its own folder, if it hasn't worked yet (task 06).
  if (PAID.has(order.status) && !order.filesSecuredAt && !order.erasedAt) {
    after(() => secureOrderFiles(order.id).catch((e) => console.error(`order ${order.id}: securing files failed`, e)));
  }
  const story = getStory(order.story);
  const refunded = (order.refunds ?? []).filter((r) => r.status === "succeeded").reduce((sum, r) => sum + r.amountCents, 0);
  return (
    <div className="mt-6 rounded-2xl bg-orange-50 p-4 text-left">
      {/* The preview draft is kept until the payment is confirmed, so a failed payment can be retried. */}
      {PAID.has(order.status) && order.offer !== "gift" && <ClearDrafts />}
      <p className="font-extrabold">
        {order.offer === "gift" ? `🎁 A movie gift for ${order.childName}` : `${story?.cover ?? ""} ${story?.title ?? "Your movie"} starring ${order.childName}`}
      </p>
      <p className="mt-1 text-sm text-muted">
        Order {orderNumber(order.id)} · {usd(order.amountCents)} · Updates go to {order.email}
      </p>
      <p className="mt-2 text-sm font-bold">{STATUS[order.status]}</p>
      {order.dueAt && PAID.has(order.status) && !order.deliveredAt && <p className="mt-1 text-sm text-muted">Due by {dueText(order.dueAt)}.</p>}
      {order.status === "delivered" && !order.erasedAt && <ResendLink order={order.id} />}
      {/* Tasks 14–15: what a pack or a gift bought. */}
      {PAID.has(order.status) && order.credit?.manage && !order.erasedAt && (
        <a className="btn btn-primary mt-3" href={`/gift/card?k=${order.credit.manage}`}>
          🎁 Open and print the gift card
        </a>
      )}
      {PAID.has(order.status) && order.offer === "pack3" && order.credit && order.status !== "refunded" && (
        <p className="mt-2 text-sm">
          Your pack code for 2 more movies: <span className="font-mono font-bold">{order.credit.code}</span>. Use it on any story&apos;s order step,
          for any of your children. It&apos;s in your email too.
        </p>
      )}
      {refunded > 0 && (
        <p className="mt-1 text-sm text-muted">
          {usd(refunded)} refunded to your original payment method (banks usually show it within 5–10 business days).
        </p>
      )}
    </div>
  );
}

export default function Success(props: PageProps<"/success">) {
  return (
    <div className="mx-auto max-w-xl px-4 py-14 text-center">
      <div className="card relative overflow-hidden p-8 sm:p-10">
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 flex justify-around text-2xl">
          {["🎉", "⭐", "🎊", "✨", "🎈"].map((e, i) => (
            <span key={i} className="animate-float" style={{ animationDelay: `${i * 0.4}s` }}>
              {e}
            </span>
          ))}
        </div>
        <p className="mt-6 text-6xl">🎬</p>
        <h1 className="mt-4 font-display text-3xl font-bold sm:text-4xl">Thank you for your order!</h1>
        <p className="mt-3 text-lg text-muted">Here&apos;s where your movie is right now.</p>
        <Suspense fallback={null}>
          <OrderSummary searchParams={props.searchParams as Promise<{ session_id?: string; order?: string }>} />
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
