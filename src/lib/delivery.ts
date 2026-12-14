import "server-only";
import { trackFixDelivered, trackStage } from "@/lib/analytics";
import { type Fix, PAID, type Order, updateOrder, withEmail } from "@/lib/orders";
import { deliveryLink } from "@/lib/privacy";

// Task 07: getting the finished movie to the family, and telling them when it is late.

const DAY_MS = 24 * 3600_000;
/** "Email me my link again": at most this many a day per order. */
export const LINK_RESENDS_PER_DAY = 3;

/**
 * The team delivers the approved movie: the family's private link (created if needed), the "ready" email for this
 * version, status "delivered". Delivering a fixed version (after a redo and a new approval) sends "updated movie".
 * Idempotent: delivering the same version again sends nothing. Delivering closes the open fixes (task 12): the time
 * from the team's redo to the family having the fixed movie is counted per fix.
 */
export async function deliverMovie(orderId: string): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  const token = await deliveryLink(orderId);
  if (!token) return { ok: false, error: "The movie isn't approved yet (or the order's data was erased)." };
  const at = new Date().toISOString();
  let closed: Fix[] = [];
  const r = await updateOrder(orderId, (o) => {
    closed = [];
    const version = o.production?.approved?.version;
    if (o.erasedAt || !version || o.status !== "ready") return null;
    closed = (o.fixes ?? []).filter((f) => !f.deliveredAt);
    return {
      ...o,
      status: "delivered",
      ...(o.fixes ? { fixes: o.fixes.map((f) => (f.deliveredAt ? f : { ...f, deliveredAt: at })) } : {}),
      deliveredAt: o.deliveredAt ?? at,
      outbox: withEmail(o, "customer-delivered", `customer-delivered:v${version}`),
      history: [...o.history, { at, status: "delivered", note: `master v${version} delivered to the family` }],
    };
  });
  if (!r) return { ok: false, error: "No such order." };
  if (!r.changed && r.order.status !== "delivered") return { ok: false, error: `The order is "${r.order.status}", not ready.` };
  if (r.changed) {
    const mode = r.order.stripe.livemode ? "live" : "test";
    await trackStage("delivered", r.order.draftId, mode);
    for (const f of closed) await trackFixDelivered(f.id, Date.parse(at) - Date.parse(f.at), Date.parse(at), mode);
  }
  return { ok: true, token };
}

/** The family asks for its link again (status page). Sends it only to the order's own email address. */
export async function resendLink(orderId: string, now = Date.now()): Promise<"queued" | "not_delivered" | "limit"> {
  let verdict: "queued" | "not_delivered" | "limit" = "not_delivered";
  await updateOrder(orderId, (o) => {
    if (o.erasedAt || o.status !== "delivered" || !o.delivery || o.delivery.revokedAt || !o.email) return null;
    const sent = o.outbox.filter((x) => x.kind === "customer-link");
    if (sent.filter((x) => now - Date.parse(x.queuedAt ?? "") < DAY_MS).length >= LINK_RESENDS_PER_DAY) {
      verdict = "limit";
      return null;
    }
    verdict = "queued";
    return { ...o, outbox: withEmail(o, "customer-link", `customer-link:${sent.length + 1}`) };
  });
  return verdict;
}

/** Is a paid order past its promised deadline without being delivered? */
export const isLate = (o: Order, now = Date.now()) =>
  PAID.has(o.status) && !o.deliveredAt && !!o.dueAt && Date.parse(o.dueAt) < now && !o.erasedAt; // a fix after delivery is not "late"

/**
 * A paid order past its deadline: the family gets one apology with the offer of a full refund, the team one
 * alert. Called by the daily cron and by the production hook. Returns whether it flagged the order now.
 */
export async function flagIfLate(orderId: string, now = Date.now()): Promise<boolean> {
  const r = await updateOrder(orderId, (o) => {
    if (!isLate(o, now) || o.outbox.some((x) => x.kind === "customer-delay")) return null;
    const at = new Date(now).toISOString();
    const withDelay = { ...o, outbox: withEmail(o, "customer-delay") };
    return {
      ...withDelay,
      outbox: withEmail(withDelay, "studio-late"),
      history: [...o.history, { at, status: o.status, note: "LATE: past the promised deadline; the family was offered a refund" }],
    };
  });
  return r?.changed ?? false;
}
