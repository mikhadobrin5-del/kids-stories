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
};

export type OutboxKind = "studio-new-order" | "customer-paid" | "studio-duplicate-payment";

/** Emails owed for this order. Written in the same atomic update as the event that causes them, so none is lost. */
export type OutboxItem = {
  kind: OutboxKind;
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
  history: { at: string; status: OrderStatus; note: string }[];
};

export const outboxItem = (kind: OutboxKind): OutboxItem => ({ kind, status: "pending", attempts: 0, leaseUntil: 0, lastError: "", sentAt: "", mail: null });

const ORDER = (id: string) => `order:${id}`;
const INDEX = "orders:index";
const INDEX_MAX = 2000;
const DRAFT = (draftId: string, offer: OfferKey) => `draft-order:${draftId}:${offer}`;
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
  for (let i = 0; i < 8; i++) {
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

/**
 * The order for this draft and offer: the existing one, or a new one. Two clicks (or two tabs) at the same time
 * get the same order, because the draft → order link is claimed with set-if-absent.
 * An unpaid order takes the latest content (the family may have repainted scenes after cancelling).
 */
export async function orderForDraft(draftId: string, content: OrderContent, consentVersion: string, now = new Date()): Promise<Order> {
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
    amountCents: OFFERS[content.offer].priceCents,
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
      await indexOrder(id).catch((e) => console.error("order index", e)); // the studio list; the order itself is safe
      return fresh;
    }
    // It exists (a second click, or an earlier visit): an unpaid order takes the latest content.
    const r = await updateOrder(id, (o) =>
      o.status === "checkout" || o.status === "payment_failed"
        ? { ...o, ...content, amountCents: OFFERS[content.offer].priceCents, consent: { version: consentVersion, at } }
        : null,
    );
    if (r) return r.order;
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

/** Newest first. The studio's order list and the daily worker read it. */
async function indexOrder(id: string): Promise<void> {
  for (let i = 0; i < 8; i++) {
    const raw = await kv().get(INDEX);
    const ids = raw ? (JSON.parse(raw) as string[]) : [];
    if (ids.includes(id)) return;
    if (await kv().cas(INDEX, raw, JSON.stringify([id, ...ids].slice(0, INDEX_MAX)))) return;
  }
  throw new Error("order index: too many concurrent updates");
}

export async function listOrderIds(limit = 200): Promise<string[]> {
  const raw = await kv().get(INDEX);
  return raw ? (JSON.parse(raw) as string[]).slice(0, limit) : [];
}
