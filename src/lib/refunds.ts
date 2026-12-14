import "server-only";
import { trackRefund, trackRefundFailed } from "@/lib/analytics";
import { usd } from "@/lib/offers";
import { PAID, type Order, updateOrder, withEmail } from "@/lib/orders";
import { revokeDeliveryLink } from "@/lib/privacy";
import { liveMode } from "@/lib/sales";
import { stripe } from "@/lib/stripe";

// Task 07: refunds. The team clicks "Refund" on the desk; Stripe does the refund; its webhook events
// (refund.created / updated / failed) are the truth we record. Rules:
// - two clicks, or a click and a retry, make one refund: the click claims a numbered attempt in the order
//   (compare-and-set), and Stripe gets that attempt's idempotency key;
// - a click whose answer from Stripe was lost is retried with the same key after a minute (Stripe returns the
//   same refund); only an attempt Stripe refused for good (failed) lets the next click make a new one;
// - refunds made in the Stripe dashboard are recorded too (the payment → order index);
// - once the whole amount is refunded the order is "refunded", production stops and the family's link dies.

const STALE_MS = 60_000;
// A refund only moves forward: requires_action → pending → succeeded → (rarely, later) failed; canceled ends a
// pending one. Stripe's events can arrive out of order (a late "pending" after "succeeded"), so an event that would
// move a refund back is stale and ignored: it must not turn a success back into money still owed.
const STAGE: Record<string, number> = { requires_action: 0, pending: 1, succeeded: 2, failed: 3, canceled: 3 };
const stage = (s: string) => STAGE[s] ?? 1;
const stripeCode = (e: unknown) => (e as { statusCode?: number }).statusCode ?? 0;

export type RefundView = {
  id: string;
  amount: number;
  currency: string;
  status: string | null;
  /** The payment refunded: a refund of a duplicate payment doesn't count toward the movie's own refund. */
  paymentIntent?: string;
  /** Stripe's creation time (seconds) and mode, for analytics (task 08). */
  created?: number;
  livemode?: boolean;
};

export type RefundResult = { ok: true; status: string; already?: boolean } | { ok: false; error: string };

export async function refundOrder(orderId: string, reason = "", now = Date.now()): Promise<RefundResult> {
  if (!process.env.STRIPE_SECRET_KEY) return { ok: false, error: "Stripe is not configured." };
  let attempt = 0;
  const claim = await updateOrder(orderId, (o) => {
    const req = o.refundRequest;
    if (!o.stripe.paymentIntent || !PAID.has(o.status)) return null;
    if (req?.status === "sent") return null; // Stripe has this refund already
    if (req?.status === "requested" && now - Date.parse(req.at) < STALE_MS) return null; // another click is on it
    // A request whose answer was lost retries the same attempt (same key, same refund); a failed one starts anew.
    attempt = req?.status === "requested" ? req.attempt : (req?.attempt ?? 0) + 1;
    const at = new Date(now).toISOString();
    return {
      ...o,
      refundRequest: { attempt, status: "requested", at, error: "", reason, refundId: "" },
      history: [...o.history, { at, status: o.status, note: `refund requested (attempt ${attempt})${reason ? `: ${reason}` : ""}` }],
    };
  });
  if (!claim) return { ok: false, error: "No such order." };
  if (!claim.changed) {
    const o = claim.order;
    if (o.refundRequest) return { ok: true, status: o.refundRequest.status, already: true };
    if (!o.stripe.paymentIntent) return { ok: false, error: "This order has no payment to refund." };
    return { ok: false, error: `The order is "${o.status}": nothing to refund.` };
  }
  try {
    const r = await stripe().refunds.create(
      { payment_intent: claim.order.stripe.paymentIntent, reason: "requested_by_customer", metadata: { order_id: orderId } },
      { idempotencyKey: `refund:${orderId}:${attempt}` },
    );
    await updateOrder(orderId, (o) => {
      if (o.refundRequest?.attempt !== attempt) return null;
      // Its refund.failed event may have come in while we waited for this answer (before the request knew the
      // refund's id): then the attempt is over, and the next click must be able to try again (Codex review, stage 4).
      const known = o.refunds?.find((x) => x.id === r.id)?.status ?? r.status ?? "";
      const dead = known === "failed" || known === "canceled";
      return { ...o, refundRequest: { ...o.refundRequest, status: dead ? "failed" : "sent", refundId: r.id, error: dead ? `refund ${known}` : "" } };
    }).catch((e) => console.error(`order ${orderId}: refund ${r.id} sent, not marked`, e)); // the webhook records it too
    // Stripe has the refund: recording it here is a head start on its webhook, which records it anyway.
    await recordRefund(orderId, { id: r.id, amount: r.amount, currency: r.currency, status: r.status, paymentIntent: claim.order.stripe.paymentIntent, created: r.created, livemode: liveMode() }).catch(
      (e) => console.error(`order ${orderId}: recording refund ${r.id} failed, the webhook will`, e),
    );
    return { ok: true, status: r.status ?? "pending" };
  } catch (e) {
    const code = stripeCode(e);
    const final = code >= 400 && code < 500 && code !== 409 && code !== 429;
    const error = e instanceof Error ? e.message : String(e);
    await updateOrder(orderId, (o) =>
      o.refundRequest?.attempt === attempt ? { ...o, refundRequest: { ...o.refundRequest, status: final ? "failed" : "requested", error } } : null,
    );
    return { ok: false, error: final ? `Stripe refused the refund: ${error}` : `Stripe didn't answer (${error}). Try again in a minute: it won't refund twice.` };
  }
}

/**
 * Records a refund as Stripe reports it (idempotent by refund id and status). A refund that succeeds emails the
 * family; one that fails alerts the team; once the whole amount is back, the order is "refunded". Throws if the
 * store fails, so the webhook fails and Stripe retries.
 */
export async function recordRefund(orderId: string, r: RefundView): Promise<Order | null> {
  const at = new Date().toISOString();
  const status = r.status ?? "pending";
  const res = await updateOrder(orderId, (o) => {
    const prev = o.refunds?.find((x) => x.id === r.id);
    if (prev && stage(status) < stage(prev.status)) return null; // a stale event (Codex review, stage 4)
    if (prev && stage(status) === stage(prev.status) && (prev.status !== status || prev.amountCents === r.amount)) return null; // nothing new
    // A refund of a duplicate payment (another session that also took money) gives back that payment, not the movie.
    const duplicate = !!r.paymentIntent && !!o.stripe.paymentIntent && r.paymentIntent !== o.stripe.paymentIntent;
    const entry = { id: r.id, amountCents: r.amount, currency: r.currency, status, at: prev?.at ?? at, ...(duplicate || prev?.duplicate ? { duplicate: true } : {}) };
    const refunds = [...(o.refunds ?? []).filter((x) => x.id !== r.id), entry];
    let next: Order = { ...o, refunds };
    if (status === "succeeded" && prev?.status !== "succeeded") {
      const back = refunds.filter((x) => x.status === "succeeded" && !x.duplicate).reduce((sum, x) => sum + x.amountCents, 0);
      const full = !entry.duplicate && back >= o.amountCents;
      next = {
        ...next,
        status: full ? "refunded" : o.status,
        outbox: withEmail(next, "customer-refunded", `customer-refunded:${r.id}`),
        history: [
          ...o.history,
          { at, status: full ? "refunded" : o.status, note: `refund ${r.id}: ${usd(r.amount)} back to the family${entry.duplicate ? " (duplicate payment)" : full ? " (in full)" : ""}` },
        ],
      };
    }
    if ((status === "failed" || status === "canceled") && prev?.status !== status) {
      // A refund that had succeeded can still fail later (Stripe does this rarely). If it was part of a full refund,
      // the family is owed money again: the order goes back to "paid" so the desk can refund it again, and a desk
      // request that Stripe had accepted no longer blocks a new attempt (Codex review, stage 4).
      const back = refunds.filter((x) => x.status === "succeeded" && !x.duplicate).reduce((sum, x) => sum + x.amountCents, 0);
      const owedAgain = o.status === "refunded" && back < o.amountCents;
      const retire = o.refundRequest && (o.refundRequest.refundId === r.id || (owedAgain && o.refundRequest.status === "sent"));
      const nextStatus = owedAgain ? "paid" : o.status;
      next = {
        ...next,
        status: nextStatus,
        outbox: withEmail(next, "studio-refund-failed", `studio-refund-failed:${r.id}`),
        refundRequest: retire && o.refundRequest ? { ...o.refundRequest, status: "failed", error: `refund ${r.id} ${status}` } : o.refundRequest,
        history: [
          ...o.history,
          { at, status: nextStatus, note: `REFUND ${status.toUpperCase()}: ${r.id}${owedAgain ? `; the family is owed ${usd(o.amountCents - back)} again: refund it again` : ""}` },
        ],
      };
    }
    return next;
  });
  // movieForToken already refuses a refunded order; this also retires the link itself.
  if (res?.changed && res.order.status === "refunded") await revokeDeliveryLink(orderId).catch((e) => console.error(`order ${orderId}: revoke`, e));
  const recorded = res?.order.refunds?.find((x) => x.id === r.id)?.status;
  const analytics = res ? { id: r.id, amountCents: r.amount, currency: r.currency, at: (r.created ?? Date.now() / 1000) * 1000, mode: ((r.livemode ?? res.order.stripe.livemode ?? liveMode()) ? "live" : "test") as "live" | "test", draftId: res.order.draftId } : null;
  // A success that later failed leaves the day's totals, as it leaves Stripe's (counted once, like the success).
  if (analytics && (recorded === "failed" || recorded === "canceled")) await trackRefundFailed(analytics);
  // Counted once by its own marker, so a retried event (after a store failure here) still gets counted.
  if (res && recorded === "succeeded") {
    await trackRefund({
      id: r.id,
      amountCents: r.amount,
      currency: r.currency,
      at: (r.created ?? Date.now() / 1000) * 1000,
      mode: (r.livemode ?? res.order.stripe.livemode ?? liveMode()) ? "live" : "test",
      draftId: res.order.draftId,
      full: res.order.status === "refunded",
    });
  }
  return res?.order ?? null;
}

/** Records a card dispute (chargeback). A new one alerts the team. */
export async function recordDispute(orderId: string, d: { id: string; amount: number; status: string; reason: string }): Promise<void> {
  const at = new Date().toISOString();
  await updateOrder(orderId, (o) => {
    const prev = o.disputes?.find((x) => x.id === d.id);
    if (prev && prev.status === d.status) return null;
    const disputes = [...(o.disputes ?? []).filter((x) => x.id !== d.id), { id: d.id, amountCents: d.amount, status: d.status, reason: d.reason, at: prev?.at ?? at }];
    return {
      ...o,
      disputes,
      outbox: prev ? o.outbox : withEmail(o, "studio-dispute", `studio-dispute:${d.id}`),
      history: [...o.history, { at, status: o.status, note: `dispute ${d.id}: ${d.status}${d.reason ? ` (${d.reason})` : ""}` }],
    };
  });
}
