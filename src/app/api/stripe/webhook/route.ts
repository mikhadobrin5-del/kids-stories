import { after } from "next/server";
import type Stripe from "stripe";
import { notifyPaid } from "@/lib/fulfil";
import { kv } from "@/lib/kv";
import { type Order, dueFrom, getOrder, transition } from "@/lib/orders";
import { liveMode } from "@/lib/sales";
import { stripe } from "@/lib/stripe";

// Stripe tells us about payments here. Rules (Stripe "fulfil orders" guide, launch task 04):
// - The signature is checked on the raw body; events from the other mode (live vs test) are ignored.
// - The order id comes from our metadata; amount and currency must match what we stored for that order.
// - "completed" with payment_status "paid" pays the order; "unpaid" waits for async_payment_succeeded/failed.
// - Every step is an atomic status change, so a repeated or out-of-order event can never pay twice or
//   send the paid emails twice. We answer 2xx only after the change is stored; heavy work runs after the response.

const SEEN = (id: string) => `stripe-event:${id}`;

type Outcome = { status: number; body: Record<string, unknown> };
const ok = (body: Record<string, unknown>): Outcome => ({ status: 200, body: { received: true, ...body } });

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("webhook secret not configured", { status: 500 });

  const payload = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe().webhooks.constructEvent(payload, request.headers.get("stripe-signature") ?? "", secret);
  } catch {
    return new Response("bad signature", { status: 400 });
  }

  if (event.livemode !== liveMode()) return Response.json({ received: true, ignored: "other mode" });
  if (await kv().get(SEEN(event.id))) return Response.json({ received: true, duplicate: true });

  let outcome: Outcome;
  try {
    outcome = await handle(event);
  } catch (e) {
    console.error("webhook failed", event.id, event.type, e);
    return new Response("temporary failure", { status: 500 }); // Stripe retries
  }
  // Remember the event only once it has been handled, so a failure above is retried rather than skipped.
  await kv()
    .set(SEEN(event.id), "1", { ttlSeconds: 30 * 24 * 3600 })
    .catch(() => undefined);
  return Response.json(outcome.body, { status: outcome.status });
}

async function handle(event: Stripe.Event): Promise<Outcome> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      return session(event.type, event.data.object as Stripe.Checkout.Session);
    default:
      return ok({ ignored: event.type });
  }
}

/** Does this session really pay for this order? */
function matches(order: Order, s: Stripe.Checkout.Session): string | null {
  if (s.amount_total !== order.amountCents) return `amount ${s.amount_total} ≠ ${order.amountCents}`;
  if (s.currency !== order.currency) return `currency ${s.currency} ≠ ${order.currency}`;
  if (s.mode !== "payment") return `mode ${s.mode}`;
  return null;
}

async function session(type: Stripe.Event["type"], s: Stripe.Checkout.Session): Promise<Outcome> {
  const id = s.metadata?.order_id ?? s.client_reference_id ?? "";
  const order = await getOrder(id);
  if (!order) {
    console.error("webhook: no order for session", s.id, id);
    return ok({ ignored: "unknown order" }); // not ours (or older than the order store); nothing to retry
  }
  const at = new Date();
  const pi = typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? "");
  const stripeInfo = (o: Order) => ({ stripe: { ...o.stripe, paymentIntent: pi || o.stripe.paymentIntent, livemode: s.livemode } });

  if (type === "checkout.session.expired") {
    // Only forget the session if it is the one we would send the family to; the order stays open for a new one.
    const r = await transition(order.id, ["checkout"], "checkout", `session ${s.id} expired`, (o) =>
      o.stripe.sessionId === s.id ? { stripe: { ...o.stripe, sessionId: "", sessionUrl: "", expiresAt: 0 } } : {},
    );
    return ok({ order: order.id, expired: r.moved });
  }

  const mismatch = matches(order, s);
  if (mismatch) {
    console.error("webhook: session does not match order", s.id, order.id, mismatch);
    return ok({ order: order.id, ignored: `mismatch: ${mismatch}` });
  }

  if (type === "checkout.session.async_payment_failed") {
    const r = await transition(order.id, ["checkout", "payment_pending"], "payment_failed", `payment failed (${s.id})`, stripeInfo);
    return ok({ order: order.id, failed: r.moved });
  }

  const paid = s.payment_status === "paid" || type === "checkout.session.async_payment_succeeded";
  if (!paid) {
    // Completed, but the money hasn't arrived (e.g. a bank debit). Wait for async_payment_succeeded.
    const r = await transition(order.id, ["checkout", "payment_failed"], "payment_pending", `awaiting payment (${s.id})`, stripeInfo);
    return ok({ order: order.id, pending: r.moved });
  }

  const r = await transition(order.id, ["checkout", "payment_pending", "payment_failed"], "paid", `paid (${s.id})`, (o) => ({
    ...stripeInfo(o),
    paidAt: at.toISOString(),
    dueAt: dueFrom(at),
  }));
  // Only the request that actually moved the order to "paid" notifies anyone.
  if (r.moved && r.order) {
    const paidOrder = r.order;
    runAfterResponse(() => notifyPaid(paidOrder));
  }
  return ok({ order: order.id, paid: r.moved });
}

/** Next's after() outside a request (tests) throws; then just run it in the background. */
function runAfterResponse(task: () => Promise<void>) {
  const safe = () => task().catch((e) => console.error("after-payment task failed", e));
  try {
    after(safe);
  } catch {
    void safe();
  }
}
