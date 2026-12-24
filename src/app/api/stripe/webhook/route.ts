import type Stripe from "stripe";
import { chargedAt, trackPayment } from "@/lib/analytics";
import { runAfterResponse } from "@/lib/background";
import { expiryFrom, issueCredit, linkGift, newCode, newToken, revokeCredit } from "@/lib/credits";
import { flushOutbox } from "@/lib/fulfil";
import { kv } from "@/lib/kv";
import { indexOrderEmail } from "@/lib/lookup";
import { type Order, PAID, dueFrom, getOrder, indexPaidOrder, indexPayment, orderIdForPayment, outboxItem, transition, updateOrder } from "@/lib/orders";
import { secureOrderFiles } from "@/lib/privacy";
import { recordDispute, recordRefund } from "@/lib/refunds";
import { OFFERS } from "@/lib/offers";
import { liveMode } from "@/lib/sales";
import { stripe } from "@/lib/stripe";

// Stripe tells us about payments here. Rules (Stripe "fulfil orders" guide, launch task 04):
// - The signature is checked on the raw body; events from the other mode (live vs test) are ignored.
// - The order id comes from our metadata; amount and currency must match what we stored for that order.
// - "completed" with payment_status "paid" pays the order; "unpaid" waits for async_payment_succeeded/failed.
// - Every step is an atomic status change, so a repeated or out-of-order event can never pay twice or
//   send the paid emails twice. We answer 2xx only after the change is stored; heavy work runs after the response.
// - Refunds and disputes (task 07) are recorded on the order, idempotently by their Stripe id and status.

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
    if (e instanceof NotYet) console.error("webhook deferred", event.id, event.type, e.message);
    else console.error("webhook failed", event.id, event.type, e);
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
      return session(event.type, event.data.object as Stripe.Checkout.Session, event.created * 1000);
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      return refund(event.data.object as Stripe.Refund, event.livemode);
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
      return dispute(event.data.object as Stripe.Dispute);
    default:
      return ok({ ignored: event.type });
  }
}

const idOf = (x: string | { id: string } | null | undefined) => (typeof x === "string" ? x : (x?.id ?? ""));

/** Thrown for an event that is ours but can't be applied yet: the webhook answers 500, so Stripe sends it again. */
class NotYet extends Error {}

/**
 * The order a refund or dispute belongs to. Our refunds carry the order id; one made in the Stripe dashboard is
 * found through its payment: our index, or else the order id we put on the PaymentIntent at checkout. If the
 * payment's own checkout event hasn't been handled yet (events can arrive in any order), the refund or dispute
 * waits for it — Stripe retries — instead of being dropped as "not ours" (Codex review, stage 4).
 */
async function orderFor(metadata: Stripe.Metadata | null | undefined, pi: string): Promise<Order | null> {
  const indexed = pi ? await orderIdForPayment(pi) : "";
  const id = metadata?.order_id || indexed || (pi ? ((await stripe().paymentIntents.retrieve(pi)).metadata?.order_id ?? "") : "");
  const order = id ? await getOrder(id) : null;
  if (order && pi && !indexed && order.stripe.paymentIntent !== pi) throw new NotYet(`payment ${pi} of order ${order.id} not recorded yet`);
  return order;
}

async function refund(r: Stripe.Refund, livemode: boolean): Promise<Outcome> {
  const pi = idOf(r.payment_intent);
  const order = await orderFor(r.metadata, pi);
  if (!order) return ok({ ignored: "refund of an unknown payment" });
  const after = await recordRefund(order.id, { id: r.id, amount: r.amount, currency: r.currency, status: r.status, paymentIntent: pi, created: r.created, livemode });
  // A refunded pack or gift (tasks 14–15): the movies it had left can't be used any more.
  if (after?.status === "refunded" && after.credit) {
    await revokeCredit(after.credit.code);
    if (after.credit.next) await revokeCredit(after.credit.next.code); // a card replacement under way
  }
  runAfterResponse(() => flushOutbox(order.id).then(() => undefined));
  return ok({ order: order.id, refund: r.status });
}

async function dispute(d: Stripe.Dispute): Promise<Outcome> {
  const order = await orderFor(d.metadata, idOf(d.payment_intent));
  if (!order) return ok({ ignored: "dispute on an unknown payment" });
  await recordDispute(order.id, { id: d.id, amount: d.amount, status: d.status, reason: d.reason });
  runAfterResponse(() => flushOutbox(order.id).then(() => undefined));
  return ok({ order: order.id, dispute: d.status });
}

/** Does this session really pay for this order? */
function matches(order: Order, s: Stripe.Checkout.Session): string | null {
  if (s.amount_total !== order.amountCents) return `amount ${s.amount_total} ≠ ${order.amountCents}`;
  if (s.currency !== order.currency) return `currency ${s.currency} ≠ ${order.currency}`;
  if (s.mode !== "payment") return `mode ${s.mode}`;
  return null;
}

/** The code a pack or gift purchase buys (tasks 14–15). */
function newCreditFor(o: Order): Order["credit"] {
  if (o.offer === "pack3") return { code: newCode("pack") };
  if (o.offer === "gift") return { code: newCode("gift"), card: newToken(), manage: newToken() };
  return null;
}

/**
 * Stores the paid order's code with its movies (a pack's first movie is this order), and a gift's card links.
 * Idempotent; throws if it can't be stored, so the event fails and Stripe retries it.
 *
 * A refund may land while the code is being stored, and finds nothing to revoke yet. So the order is read again once
 * the code is there: refunded by then, the code stops here; refunded later, the refund itself finds the code. A
 * retried event does the same for a code stored just before a crash.
 */
async function issuePaidCredit(o: Order | null, livemode: boolean): Promise<void> {
  if (!o?.credit) return;
  if (o.status === "refunded") return void (await revokeCredit(o.credit.code));
  if (!PAID.has(o.status) || !o.paidAt) return;
  const pack = o.offer === "pack3";
  await issueCredit(o.credit.code, {
    v: 1,
    kind: pack ? "pack" : "gift",
    movies: OFFERS[o.offer].movies,
    used: pack ? [{ order: o.id, at: o.paidAt }] : [],
    email: o.email,
    source: o.id,
    paidAt: o.paidAt,
    expiresAt: expiryFrom(new Date(o.paidAt)),
    remindedAt: null,
    revokedAt: null,
    livemode,
  });
  if ((await getOrder(o.id))?.status === "refunded") return void (await revokeCredit(o.credit.code));
  if (o.credit.card && o.credit.manage) await linkGift(o.id, o.credit.card, o.credit.manage);
}

async function session(type: Stripe.Event["type"], s: Stripe.Checkout.Session, eventAt: number): Promise<Outcome> {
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

  const note = (o: Order, status: Order["status"], text: string) => [...o.history, { at: at.toISOString(), status, note: text }];

  if (type === "checkout.session.async_payment_failed") {
    // Remember the failed session (always), so its older "completed, unpaid" event can't reopen the order later.
    const r = await updateOrder(order.id, (o) => {
      const known = o.stripe.failedSessions.includes(s.id);
      const move = o.status === "checkout" || o.status === "payment_pending";
      if (known && !move) return null;
      const stripeState = {
        ...stripeInfo(o).stripe,
        failedSessions: known ? o.stripe.failedSessions : [...o.stripe.failedSessions, s.id],
        // A failed session can't be paid again: forget it, so the next checkout opens a fresh one.
        ...(o.stripe.sessionId === s.id ? { sessionId: "", sessionUrl: "", expiresAt: 0 } : {}),
      };
      return move
        ? { ...o, stripe: stripeState, status: "payment_failed", history: note(o, "payment_failed", `payment failed (${s.id})`) }
        : { ...o, stripe: stripeState };
    });
    return ok({ order: order.id, failed: r?.order.status === "payment_failed" });
  }

  const paid = s.payment_status === "paid" || type === "checkout.session.async_payment_succeeded";
  if (!paid) {
    // Completed, but the money hasn't arrived (e.g. a bank debit): wait for async_payment_succeeded.
    // A stale event of a session whose payment already failed is ignored.
    const r = await updateOrder(order.id, (o) =>
      o.stripe.failedSessions.includes(s.id) || !(o.status === "checkout" || o.status === "payment_failed")
        ? null
        : { ...o, ...stripeInfo(o), status: "payment_pending", history: note(o, "payment_pending", `awaiting payment (${s.id})`) },
    );
    return ok({ order: order.id, pending: !!r?.changed });
  }

  // Paid. The order and the emails it now owes are written in one atomic step.
  // A pack or a gift (tasks 14–15) gets its code here, once: a retried event finds it on the order. A gift has no
  // movie of its own (no delivery promise, nothing for the team to make yet): its movie is ordered with the code.
  const r = await transition(order.id, ["checkout", "payment_pending", "payment_failed"], "paid", `paid (${s.id})`, (o) => ({
    stripe: { ...stripeInfo(o).stripe, paidSession: s.id },
    paidAt: at.toISOString(),
    dueAt: o.offer === "gift" ? null : dueFrom(at),
    credit: o.credit ?? newCreditFor(o),
    outbox: [...o.outbox, ...(o.offer === "gift" ? [] : [outboxItem("studio-new-order")]), outboxItem("customer-paid")],
  }));
  await issuePaidCredit(r.order ?? (await getOrder(order.id)), s.livemode);
  // Analytics (task 08): every paying session counts once (a duplicate too: Stripe reports that money as well), on
  // the day its charge was created, like reconciliation. If it can't be stored, the event fails and Stripe retries;
  // the retry finds the order paid and counts it once.
  await trackPayment({
    session: s.id,
    draftId: order.draftId,
    amountCents: s.amount_total ?? 0,
    currency: s.currency ?? order.currency,
    at: await chargedAt(pi, eventAt),
    mode: s.livemode ? "live" : "test",
  });
  if (!r.moved) {
    // Already paid. If this is a different session, the family paid twice (e.g. two open tabs): flag it for a refund.
    const dup = await updateOrder(order.id, (o) =>
      PAID.has(o.status) && o.stripe.paidSession && o.stripe.paidSession !== s.id && !o.stripe.duplicates.includes(s.id)
        ? {
            ...o,
            stripe: { ...o.stripe, duplicates: [...o.stripe.duplicates, s.id] },
            outbox: o.outbox.some((x) => x.kind === "studio-duplicate-payment") ? o.outbox : [...o.outbox, outboxItem("studio-duplicate-payment")],
            history: [...o.history, { at: at.toISOString(), status: o.status, note: `DUPLICATE payment by ${s.id}: refund it` }],
          }
        : null,
    );
    if (dup?.changed) console.error(`order ${order.id}: duplicate payment by session ${s.id}`);
  }
  // The worker and the desk find paid orders through this list. If it can't be written, the event fails (500) and
  // Stripe retries it; the retry finds the order already paid and writes the list again.
  await indexPaidOrder(order.id);
  // "Find my order" looks paid orders up by email (task 09). Not worth failing a payment for: logged instead.
  const cur = r.order ?? order;
  if (!cur.erasedAt) await indexOrderEmail(order.id, cur.email).catch((e) => console.error(`order ${order.id}: email index`, e));
  // Refunds and disputes name the payment: remember which order it paid (Stripe retries if this fails). A duplicate
  // payment is indexed too, so its refund finds the order (recorded without counting as a refund of the movie).
  if (pi) await indexPayment(pi, order.id);
  if (r.moved && r.order?.erasedAt) {
    // The family's data was erased while a checkout page was still open (erasing closes it, so this is a race).
    console.error(`order ${order.id}: paid after its data was erased`);
    await updateOrder(order.id, (o) => ({ ...o, history: [...o.history, { at: at.toISOString(), status: o.status, note: "PAID AFTER ERASE: refund it" }] }));
  }
  runAfterResponse(async () => {
    // Paid: the order's files move to its own folder now, before the 31-day preview cleanup can remove them. It is
    // a no-op once done (filesSecuredAt), so every paid event tries again until it has worked; the status page,
    // the daily cron and production start try too.
    await secureOrderFiles(order.id).catch((e) => console.error(`order ${order.id}: securing files failed`, e));
    await flushOutbox(order.id);
  });
  return ok({ order: order.id, paid: r.moved });
}
