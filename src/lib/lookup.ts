import "server-only";
import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";
import { type Order, PAID, getOrder, updateOrder, withEmail } from "@/lib/orders";

// "Find my order" (audit task 09): a family that lost its emails types the address it ordered with, and we email that
// address the order's status page (and the movie's link, if it was delivered). Nothing is ever shown on the page or
// sent anywhere else, and the answer is the same whether or not there is an order, so the form reveals nothing.
//
// The webhook lists each paid order under a hash of its email (`orders:email:<hash>`); an erase takes it off.

const MAX_PER_EMAIL = 20;
/** Lookup emails per order per day: enough for a family, too few to flood an inbox. */
export const LOOKUPS_PER_DAY = 2;
const DAY_MS = 24 * 3600_000;

export const normalEmail = (email: string) => email.trim().toLowerCase();
/** What stands for a family's address wherever the address itself isn't needed. */
export const emailHash = (email: string) => createHash("sha256").update(`order-email:${normalEmail(email)}`).digest("hex").slice(0, 40);
const LIST = (hash: string) => `orders:email:${hash}`;
const KEY = (email: string) => LIST(emailHash(email));

async function edit(email: string, change: (ids: string[]) => string[] | null): Promise<void> {
  const key = KEY(email);
  for (let i = 0; i < 8; i++) {
    const raw = await kv().get(key);
    const next = change(raw ? (JSON.parse(raw) as string[]) : []);
    if (!next) return;
    // Emptied: nothing about this address stays behind. Deleted only if nobody changed the list meanwhile (a payment
    // adding another order of the same address), else read again (Codex review, task 09).
    if (await kv().cas(key, raw, next.length ? JSON.stringify(next) : null)) return;
  }
  throw new Error("order email index: too many concurrent updates");
}

/** Lists a paid order under its email (idempotent). */
export function indexOrderEmail(orderId: string, email: string): Promise<void> {
  if (!email) return Promise.resolve();
  return edit(email, (ids) => (ids.includes(orderId) ? null : [orderId, ...ids].slice(0, MAX_PER_EMAIL)));
}

/** Takes an order off its email's list (an erase). */
export function unindexOrderEmail(orderId: string, email: string): Promise<void> {
  if (!email) return Promise.resolve();
  return edit(email, (ids) => (ids.includes(orderId) ? ids.filter((x) => x !== orderId) : null));
}

const findable = (o: Order | null, email: string): o is Order => !!o && !o.erasedAt && PAID.has(o.status) && normalEmail(o.email) === normalEmail(email);

/**
 * Queues a lookup email on every paid order of this address (at most LOOKUPS_PER_DAY a day each). Returns the ids
 * of the orders that got one, for the caller to send; the visitor is never told.
 */
export async function requestOrderLinks(email: string, now = Date.now()): Promise<string[]> {
  const raw = await kv().get(KEY(email));
  const ids = raw ? (JSON.parse(raw) as string[]) : [];
  const queued: string[] = [];
  for (const id of ids) {
    const o = await getOrder(id);
    if (!o || o.erasedAt) await unindexOrderEmail(id, email).catch(() => undefined); // left by an erase that raced the webhook
    if (!findable(o, email)) continue;
    const r = await updateOrder(id, (o) => {
      if (!findable(o, email)) return null;
      const sent = o.outbox.filter((x) => x.kind === "customer-lookup");
      if (sent.filter((x) => now - Date.parse(x.queuedAt ?? "") < DAY_MS).length >= LOOKUPS_PER_DAY) return null;
      return { ...o, outbox: withEmail(o, "customer-lookup", `customer-lookup:${sent.length + 1}`) };
    });
    if (r?.changed) queued.push(id);
  }
  return queued;
}

/** The paid orders of the family behind this address hash, newest first. Erased and refunded ones are left out. */
export async function familyOrders(hash: string): Promise<Order[]> {
  const raw = await kv().get(LIST(hash));
  const orders = await Promise.all((raw ? (JSON.parse(raw) as string[]) : []).map((id) => getOrder(id)));
  return orders.filter((o): o is Order => !!o && emailHash(o.email) === hash && findable(o, o.email));
}

/** Sign-in emails per address per day. */
export const FAMILY_LINKS_PER_DAY = 5;

/**
 * Queues one "My movies" sign-in email to this address, if it has a paid order (the email goes through the newest
 * one's outbox). Returns that order's id for the caller to send; the visitor is never told.
 */
export async function requestFamilyLink(email: string, now = Date.now()): Promise<string | null> {
  const [newest] = await familyOrders(emailHash(email));
  if (!newest) return null;
  const r = await updateOrder(newest.id, (o) => {
    if (!findable(o, email)) return null;
    const sent = o.outbox.filter((x) => x.kind === "customer-family");
    if (sent.filter((x) => now - Date.parse(x.queuedAt ?? "") < DAY_MS).length >= FAMILY_LINKS_PER_DAY) return null;
    return { ...o, outbox: withEmail(o, "customer-family", `customer-family:${sent.length + 1}`) };
  });
  return r?.changed ? newest.id : null;
}
