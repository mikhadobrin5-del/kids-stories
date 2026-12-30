import "server-only";
import { randomBytes } from "node:crypto";
import { kv } from "@/lib/kv";
import { MOVIE, OFFERS, type OfferKey } from "@/lib/offers";
import type { Production } from "@/lib/production";

// Orders live in our own store (Upstash Redis), keyed by an id we create before Stripe is involved.
// Stripe only ever sees the order id and the price: the child's name, photos and pictures stay here.
//
// Life of an order:
//   checkout ─▶ paid ─▶ queued ─▶ rendering ─▶ review ─▶ ready ─▶ delivered
//      │ └──▶ payment_pending (bank transfers etc.) ─▶ paid | payment_failed
//      └──▶ (session expired: stays "checkout", a new session can be opened)
// plus refunded / cancelled, set by the team.

export type OrderStatus =
  | "checkout"
  | "payment_pending"
  | "payment_failed"
  | "paid"
  | "queued"
  | "rendering"
  | "review"
  | "ready"
  | "delivered"
  | "refunded"
  | "cancelled";

/** Statuses that mean the family has paid (the movie is owed to them). */
export const PAID: ReadonlySet<OrderStatus> = new Set(["paid", "queued", "rendering", "review", "ready", "delivered"]);

export type OrderContent = {
  story: string;
  offer: OfferKey;
  childName: string;
  age: number | null;
  relationship: string;
  look: "real" | "toon";
  email: string;
  photoRefs: string[];
  avatarRef: string;
  sceneRefs: string[];
  /**
   * Task 12: the name and the dedication the family heard and confirmed before paying. The movie's narrator says the
   * name as spelled in `saying`, and the movie ends with the dedication: this very recording when the movie's voice
   * and language are the ones it was made with. Orders made before task 12 have none.
   */
  nameCheck?: NameCheck | null;
  /** Task 14: the pack price this family was shown in the price test ("p6900" / "p7900"). */
  priceVariant?: string;
  /** Task 15: a gift purchase's card (who it's from and for, and a short message). */
  gift?: { from: string; to: string; message: string } | null;
};

export type NameCheck = {
  /** How the name is said ("MY-uh"); "" when it is said as written. */
  saying: string;
  /** The last line of the movie, as typed (captions show it like this). */
  dedication: string;
  recordingRef: string;
  voice: string;
  lang: string;
  /** When the family heard the recording, and when they confirmed it by ordering. */
  heardAt: string;
  confirmedAt: string;
  /** Spelling changes the team made after the order (desk, a fix with reason "name"). */
  changedByTeam?: number;
};

export type Fix = { id: string; reason: string; at: string; what: string[]; afterDelivery: boolean; deliveredAt: string | null };

export type OutboxKind =
  | "studio-new-order"
  | "customer-paid"
  | "studio-duplicate-payment"
  // Task 07: the family's emails after payment, and what the team must act on.
  | "customer-delivered"
  | "customer-link"
  | "customer-delay"
  | "customer-refunded"
  | "studio-late"
  | "studio-refund-failed"
  | "studio-dispute"
  // Task 09: "Find my order" sends the order's status page (and the movie's link) to the order's own address.
  | "customer-lookup"
  // "My movies": a one-time sign-in link to the page with everything the family bought.
  | "customer-family"
  // Tasks 14–15: a pack or gift code with movies left runs out in a month.
  | "customer-credit-reminder";

/** Emails owed for this order. Written in the same atomic update as the event that causes them, so none is lost. */
export type OutboxItem = {
  kind: OutboxKind;
  /**
   * What makes this email unique within the order (e.g. "customer-delivered:v2", "customer-refunded:re_…"); also
   * Resend's idempotency key. Items written before keys existed use their kind.
   */
  key?: string;
  /** When the email became due. */
  queuedAt?: string;
  status: "pending" | "sending" | "sent" | "failed";
  attempts: number;
  /** While "sending": until when this attempt owns the item (a crashed attempt is retried after it). */
  leaseUntil: number;
  lastError: string;
  sentAt: string;
  /**
   * The exact message, composed once before its first send and reused by every retry: Resend refuses a reused
   * idempotency key with a different payload, and a recomposed message would differ (fresh signed links).
   * Cleared once sent.
   */
  mail?: { to: string; subject: string; text: string } | null;
};

export type StripeState = {
  /** The session we send the family to, while Stripe still accepts it. */
  sessionId: string;
  sessionUrl: string;
  expiresAt: number;
  /** Sessions created so far; the next one uses attempt + 1 in its idempotency key. */
  attempt: number;
  /** The next session's attempt number and exact parameters, stored before calling Stripe so a retry repeats them. */
  pending: { attempt: number; params: string } | null;
  paymentIntent: string;
  livemode: boolean | null;
  /** The session that paid this order, and any other session that also took money (to refund). */
  paidSession: string;
  duplicates: string[];
  /** Sessions whose delayed payment failed: a stale "completed" event for them must not reopen the order. */
  failedSessions: string[];
};

export type Order = OrderContent & {
  v: 1;
  id: string;
  draftId: string;
  status: OrderStatus;
  amountCents: number;
  currency: "usd";
  consent: { version: string; at: string };
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
  /** Delivery deadline promised at checkout, set when the payment is confirmed. */
  dueAt: string | null;
  stripe: StripeState;
  outbox: OutboxItem[];
  /** The full movie's jobs, runs and costs (task 05); set when the team starts production. */
  production?: Production | null;
  /** Preview files the order was copied from (task 06): left for the preview page, removed by an erase. */
  previewRefs?: string[];
  /** When the order's files were copied into its own folder (task 06); until then every paid event retries it. */
  filesSecuredAt?: string | null;
  /** Stored files an erase still has to delete (kept until the deletion succeeds, so an erase can be re-run). */
  eraseQueue?: string[];
  /** When an erase finished deleting the stored files. `erasedAt` without it: the deletion still has to be finished. */
  erasedFilesAt?: string | null;
  /** How many times late files were handed to the erase (requeueErase); an erase pass finishes only if unchanged. */
  eraseRequests?: number;
  /** The family's private link to the finished movie (task 06): revocable, never the file's own address. */
  delivery?: { token: string; createdAt: string; revokedAt: string | null } | null;
  /** Set when the child's data was erased (task 06): names, emails, photos and files are gone, the record stays. */
  erasedAt?: string | null;
  /** First delivery of the movie to the family (task 07): the fix-or-refund window counts from here. */
  deliveredAt?: string | null;
  /** The team's refund click (task 07): one Stripe refund per attempt, whatever the number of clicks. */
  refundRequest?: { attempt: number; status: "requested" | "sent" | "failed"; at: string; error: string; reason: string; refundId: string } | null;
  /** Refunds as Stripe reports them (ours and any made in the Stripe dashboard). */
  refunds?: { id: string; amountCents: number; currency: string; status: string; at: string; duplicate?: boolean }[];
  /**
   * Task 12: what the team redid and why (desk "Redo" with a reason, or a new spelling of the name). Redos with the
   * same reason before the next delivery are one fix; delivering the fixed movie closes it (the time it took).
   */
  fixes?: Fix[];
  /** Card disputes (chargebacks) as Stripe reports them. */
  disputes?: { id: string; amountCents: number; status: string; reason: string; at: string }[];
  /**
   * Tasks 14–15: the code this purchase bought (a pack's two more movies, or a gift), issued when it is paid. A gift
   * also has its card's QR link token and the buyer's private key for replacing a lost card.
   */
  /** Tasks 14–15: the pack's or gift's code; `next` is a gift card replacement under way (resumed by a retry). */
  credit?: { code: string; card?: string; manage?: string; next?: { code: string; card: string } | null } | null;
  /** The code that paid for this movie instead of a card payment (its first letters only, for the desk). */
  paidWith?: string | null;
  history: { at: string; status: OrderStatus; note: string }[];
};

export const outboxItem = (kind: OutboxKind, key: string = kind): OutboxItem => ({
  kind,
  key,
  queuedAt: new Date().toISOString(),
  status: "pending",
  attempts: 0,
  leaseUntil: 0,
  lastError: "",
  sentAt: "",
  mail: null,
});

export const itemKey = (item: OutboxItem) => item.key ?? item.kind;

/** The outbox with this email added, unless the order already owes or sent it. */
export const withEmail = (o: Order, kind: OutboxKind, key: string = kind): OutboxItem[] =>
  o.outbox.some((x) => itemKey(x) === key) ? o.outbox : [...o.outbox, outboxItem(kind, key)];

const ORDER = (id: string) => `order:${id}`;
// Two lists of order ids, newest first. "all" (every checkout, capped) feeds the desk's full view. "paid" (every
// order that was ever paid, never trimmed) is the one the worker and the desk rely on: the webhook writes it and
// answers 500 if it can't, so Stripe retries until it is there.
const INDEX = { all: "orders:index", paid: "orders:paid", erasing: "orders:erasing" } as const;
const ALL_MAX = 2000;
export type OrderView = keyof typeof INDEX;
export const DRAFT = (draftId: string, offer: OfferKey) => `draft-order:${draftId}:${offer}`;
export const ORDER_ID = /^ord_[0-9a-f]{20}$/;
export const DRAFT_ID = /^[0-9a-f-]{16,64}$/i;

export const newOrderId = () => `ord_${randomBytes(10).toString("hex")}`;

/** A short, readable order number for emails and the success page: "TM-1A2B-3C4D". */
export const orderNumber = (id: string) => `TM-${id.slice(-8, -4).toUpperCase()}-${id.slice(-4).toUpperCase()}`;

export async function getOrder(id: string): Promise<Order | null> {
  if (!ORDER_ID.test(id)) return null;
  const raw = await kv().get(ORDER(id));
  return raw ? (JSON.parse(raw) as Order) : null;
}

/**
 * Applies `change` to an order atomically (compare-and-set, retried on a concurrent write).
 * `change` returns null to leave the order as it is. Returns the stored order, or null if it doesn't exist.
 */
export async function updateOrder(id: string, change: (o: Order) => Order | null): Promise<{ order: Order; changed: boolean } | null> {
  for (let i = 0; i < UPDATE_TRIES; i++) {
    if (i) await backOff(i);
    const raw = await kv().get(ORDER(id));
    if (!raw) return null;
    const cur = JSON.parse(raw) as Order;
    const next = change(structuredClone(cur));
    if (!next) return { order: cur, changed: false };
    next.updatedAt = new Date().toISOString();
    if (await kv().cas(ORDER(id), raw, JSON.stringify(next))) return { order: next, changed: true };
  }
  throw new Error(`order ${id}: too many concurrent updates`);
}

// Many workers write one order at once when its jobs finish together (one provider webhook each, plus the desk and
// the cron). A writer that lost the compare-and-set waits a short random time before reading again, so they stop
// colliding; 8 tries without a pause were not enough for 30 workers on one order (audit Q08 load test).
const UPDATE_TRIES = 20;
const backOff = (i: number) => new Promise((r) => setTimeout(r, Math.random() * Math.min(5 * 2 ** i, 100)));

/**
 * The order for this draft and offer: the existing one, or a new one. Two clicks (or two tabs) at the same time
 * get the same order, because the draft → order link is claimed with set-if-absent.
 * An unpaid order takes the latest content (the family may have repainted scenes after cancelling).
 */
export async function orderForDraft(
  draftId: string,
  content: OrderContent,
  consentVersion: string,
  now = new Date(),
  /** The price when it isn't the offer's own (the pack's price test, task 14). */
  amountCents: number = OFFERS[content.offer].priceCents,
): Promise<Order> {
  const candidate = newOrderId();
  const link = DRAFT(draftId, content.offer);
  const claimed = await kv().set(link, candidate, { onlyIfAbsent: true, ttlSeconds: 90 * 24 * 3600 });
  const id = claimed ? candidate : ((await kv().get(link)) ?? candidate);
  const at = now.toISOString();
  const fresh: Order = {
    v: 1,
    id,
    draftId,
    status: "checkout",
    ...content,
    amountCents,
    currency: "usd",
    consent: { version: consentVersion, at },
    createdAt: at,
    updatedAt: at,
    paidAt: null,
    dueAt: null,
    stripe: {
      sessionId: "",
      sessionUrl: "",
      expiresAt: 0,
      attempt: 0,
      pending: null,
      paymentIntent: "",
      livemode: null,
      paidSession: "",
      duplicates: [],
      failedSessions: [],
    },
    outbox: [],
    history: [{ at, status: "checkout", note: claimed ? "order created" : "order created for an existing draft link" }],
  };

  for (let i = 0; i < 20; i++) {
    // Create the order if it doesn't exist yet. This also heals a link whose first order write never happened
    // (a crash or a store error between the two writes): any later click creates the order for that link.
    if (await kv().cas(ORDER(id), null, JSON.stringify(fresh))) {
      await addToIndex("all", id).catch((e) => console.error("order index", e)); // repaired on the next click
      return fresh;
    }
    // It exists (a second click, or an earlier visit): an unpaid order takes the latest content.
    const r = await updateOrder(id, (o) =>
      // Never write the family's content back into an order whose data was erased (an erase may run concurrently).
      !o.erasedAt && (o.status === "checkout" || o.status === "payment_failed")
        ? { ...o, ...content, amountCents, consent: { version: consentVersion, at } }
        : null,
    );
    if (r?.order.erasedAt) {
      // The link still pointed at an erased order: drop it, so the next click starts a new order.
      await kv().del(link);
      throw new Error(`order ${id} was erased; the next click starts a new order`);
    }
    if (r) {
      // Every click re-checks the list, so an order whose first indexing failed is listed again.
      await addToIndex("all", id).catch((e) => console.error("order index", e));
      return r.order;
    }
    await new Promise((res) => setTimeout(res, 50)); // deleted between the two calls: try again
  }
  throw new Error(`order ${id} for draft ${draftId} could not be created`);
}

/** Moves an order to `status` with a history note, only from one of `from`. Returns whether it moved. */
export async function transition(
  id: string,
  from: OrderStatus[],
  status: OrderStatus,
  note: string,
  extra: (o: Order) => Partial<Order> = () => ({}),
): Promise<{ order: Order | null; moved: boolean }> {
  const r = await updateOrder(id, (o) => {
    if (!from.includes(o.status)) return null;
    const at = new Date().toISOString();
    return { ...o, ...extra(o), status, history: [...o.history, { at, status, note }] };
  });
  return { order: r?.order ?? null, moved: r?.changed ?? false };
}

/** Deadline for an order paid at `paidAt`. */
export const dueFrom = (paidAt: Date) => new Date(paidAt.getTime() + MOVIE.deliveryHours * 3600_000).toISOString();

// Stripe's refunds and disputes name the payment, not our order: the webhook records which order a payment paid.
const PAYMENT = (pi: string) => `payment-order:${pi}`;

/** Remembers which order a payment paid. Throws on failure (the webhook then fails and Stripe retries). */
export async function indexPayment(paymentIntent: string, orderId: string): Promise<void> {
  if (paymentIntent) await kv().set(PAYMENT(paymentIntent), orderId);
}

export async function orderIdForPayment(paymentIntent: string): Promise<string> {
  return paymentIntent ? ((await kv().get(PAYMENT(paymentIntent))) ?? "") : "";
}

/** Adds an order to a list (idempotent). Throws if the store keeps refusing, so callers can retry. */
async function addToIndex(view: OrderView, id: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const raw = await kv().get(INDEX[view]);
    const ids = raw ? (JSON.parse(raw) as string[]) : [];
    if (ids.includes(id)) return;
    const next = [id, ...ids];
    if (await kv().cas(INDEX[view], raw, JSON.stringify(view === "all" ? next.slice(0, ALL_MAX) : next))) return;
  }
  throw new Error(`order index ${view}: too many concurrent updates`);
}

/** Records a paid order in the list the worker and the desk read. Called by the webhook; throws on failure. */
export const indexPaidOrder = (id: string) => addToIndex("paid", id);

/** Orders whose erase hasn't finished deleting files: the daily cron finishes them. */
export const markErasing = (id: string) => addToIndex("erasing", id);

/**
 * Files of an erased order whose deletion failed (e.g. a worker's result that landed after the erase): queued, and
 * the order listed again as erasing, so the desk's "Finish erasing" and the daily cron delete them.
 */
export async function requeueErase(id: string, refs: string[]): Promise<void> {
  // Counted, so an erase pass that is running right now knows it didn't cover this (even a folder-only request).
  await updateOrder(id, (o) => ({
    ...o,
    eraseQueue: [...new Set([...(o.eraseQueue ?? []), ...refs])],
    eraseRequests: (o.eraseRequests ?? 0) + 1,
    erasedFilesAt: null,
  }));
  await markErasing(id);
}

/**
 * Takes a finished erase off the list. Re-checks the order afterwards: a requeueErase that slipped in between
 * (its order update before our removal, its markErasing before it too) would otherwise be dropped from the list.
 */
export async function unmarkErasing(id: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const raw = await kv().get(INDEX.erasing);
    const ids = raw ? (JSON.parse(raw) as string[]) : [];
    if (!ids.includes(id)) break;
    if (await kv().cas(INDEX.erasing, raw, JSON.stringify(ids.filter((x) => x !== id)))) break;
    if (i === 7) throw new Error("order index erasing: too many concurrent updates");
  }
  const o = await getOrder(id);
  if (o?.erasedAt && !o.erasedFilesAt) await markErasing(id);
}

/** A page of one list, newest first, and the list's length. */
export async function listOrderIds(view: OrderView = "paid", offset = 0, limit = 100): Promise<{ ids: string[]; total: number }> {
  const raw = await kv().get(INDEX[view]);
  const ids = raw ? (JSON.parse(raw) as string[]) : [];
  return { ids: ids.slice(offset, offset + limit), total: ids.length };
}
