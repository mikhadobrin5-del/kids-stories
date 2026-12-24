import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { kv } from "@/lib/kv";

// Tasks 14–15: prepaid movies. A 3-movie pack is the movie it was bought with plus two more; a gift is one movie bought
// without a photo, for someone else. Either way the family gets a code and uses it on a preview's order step, with no
// email back and forth. Only the code's hash is the key: a code is a bearer secret, like the movie's private link.
//
// Each use is one movie for one child, ordered with that child's own photo permission (the order step asks for it every
// time). A code works for a year; a month before it runs out with movies left, the buyer gets a reminder. A refund of
// the purchase revokes what's left, and a lost gift card can be replaced (the old code and QR link stop working).

export type CreditKind = "pack" | "gift";
export type Credit = {
  v: 1;
  kind: CreditKind;
  movies: number;
  /** Orders made with it (a pack's own first movie included). */
  used: { order: string; at: string }[];
  /** The buyer's address for the reminder; "" once they asked us to erase their data. */
  email: string;
  /** The order that paid for it (the pack's first movie, or the gift purchase). */
  source: string;
  paidAt: string;
  expiresAt: string;
  remindedAt: string | null;
  revokedAt: string | null;
  /** Set when a replacement revoked it: the code that carries on (a retried replacement finishes issuing it). */
  replacedBy?: string;
  livemode: boolean | null;
};

export const VALID_MONTHS = 12;
export const REMIND_DAYS = 30;
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I: read off a card or a phone
const PREFIX: Record<CreditKind, string> = { pack: "PK", gift: "GIFT" };
export const CODE = /^(PK|GIFT)-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const LIST = "credits:list";
const LIST_MAX = 20_000;

const hash = (code: string) => createHash("sha256").update(code).digest("hex");
const KEY = (code: string) => `credit:${hash(code)}`;

/** A new code: 60 random bits, e.g. GIFT-7KQ2-M9XD-R4PW. */
export function newCode(kind: CreditKind): string {
  const b = randomBytes(12);
  const s = [...b].map((x) => CHARS[x % 32]).join(""); // 256 is a multiple of 32: no bias
  return `${PREFIX[kind]}-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/** A code as typed (any case, with spaces, dashes or none), or null. */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const m = /^(PK|GIFT)([A-Z0-9]{12})$/.exec(raw.toUpperCase().replace(/[^A-Z0-9]/g, ""));
  if (!m) return null;
  const code = `${m[1]}-${m[2].slice(0, 4)}-${m[2].slice(4, 8)}-${m[2].slice(8)}`;
  return CODE.test(code) ? code : null;
}

export const remaining = (c: Credit) => Math.max(0, c.movies - c.used.length);
export const isExpired = (c: Credit, now = Date.now()) => Date.parse(c.expiresAt) <= now;
export const expiryFrom = (paidAt: Date) => {
  const d = new Date(paidAt);
  d.setUTCMonth(d.getUTCMonth() + VALID_MONTHS);
  return d.toISOString();
};
const ttlFor = (c: Credit) => Math.max(3600, Math.ceil((Date.parse(c.expiresAt) - Date.now()) / 1000) + 90 * 24 * 3600);

async function read(key: string): Promise<{ raw: string; credit: Credit } | null> {
  const raw = await kv().get(key);
  return raw ? { raw, credit: JSON.parse(raw) as Credit } : null;
}

const edit = (code: string, change: (c: Credit) => Credit | null) => editKey(KEY(code), change);

async function editKey(key: string, change: (c: Credit) => Credit | null): Promise<{ credit: Credit; changed: boolean } | null> {
  for (let i = 0; i < 20; i++) {
    const cur = await read(key);
    if (!cur) return null;
    const next = change(structuredClone(cur.credit));
    if (!next) return { credit: cur.credit, changed: false };
    if (await kv().cas(key, cur.raw, JSON.stringify(next))) return { credit: next, changed: true };
    await new Promise((r) => setTimeout(r, Math.random() * 40));
  }
  throw new Error("credit: too many concurrent updates");
}

async function listAdd(h: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const raw = await kv().get(LIST);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    if (list.includes(h)) return;
    if (await kv().cas(LIST, raw, JSON.stringify([h, ...list].slice(0, LIST_MAX)))) return;
  }
  throw new Error("credit list: too many concurrent updates");
}

/**
 * Stores a paid credit under its code. Idempotent: a repeat (a retried payment event) leaves the stored one as it is.
 * Throws if it can't be stored, so the payment event fails and is retried.
 */
export async function issueCredit(code: string, c: Credit): Promise<void> {
  await kv().set(KEY(code), JSON.stringify(c), { onlyIfAbsent: true, ttlSeconds: ttlFor(c) });
  await listAdd(hash(code));
}

export async function creditFor(code: string): Promise<Credit | null> {
  return (await read(KEY(code)))?.credit ?? null;
}

export type UseResult = "ok" | "unknown" | "expired" | "used_up" | "revoked";

/** Takes one movie for this order (atomically; a repeat for the same order takes nothing more). */
export async function spendCredit(code: string, orderId: string, now = Date.now()): Promise<UseResult> {
  let why: UseResult = "ok";
  const r = await edit(code, (c) => {
    if (c.used.some((u) => u.order === orderId)) return null;
    if (c.revokedAt) return ((why = "revoked"), null);
    if (isExpired(c, now)) return ((why = "expired"), null);
    if (!remaining(c)) return ((why = "used_up"), null);
    return { ...c, used: [...c.used, { order: orderId, at: new Date(now).toISOString() }] };
  });
  return r ? why : "unknown";
}

/** Gives back the movie this order took (the order could not be started after all). */
export async function giveBackCredit(code: string, orderId: string): Promise<void> {
  await edit(code, (c) => (c.used.some((u) => u.order === orderId) ? { ...c, used: c.used.filter((u) => u.order !== orderId) } : null));
}

/** Stops the code (its purchase was refunded, or it was replaced): what's left can't be used any more. */
export async function revokeCredit(code: string, now = new Date()): Promise<boolean> {
  const r = await edit(code, (c) => (c.revokedAt ? null : { ...c, revokedAt: now.toISOString() }));
  return !!r?.changed;
}

/**
 * A lost gift card: the old code stops at once and a new code carries what was left. The old one is revoked first,
 * so a use racing the swap either lands before it (and is carried over) or is refused. Resumable: a retry with the
 * same new code (after a storage failure) finishes issuing it; a code revoked for another reason (a refund) is never
 * carried over.
 */
export async function replaceCode(oldCode: string, newCode_: string, now = new Date()): Promise<Credit | null> {
  await edit(oldCode, (c) => (c.revokedAt ? null : { ...c, revokedAt: now.toISOString(), replacedBy: newCode_ }));
  const old = await creditFor(oldCode);
  if (!old || old.replacedBy !== newCode_) return null;
  const fresh: Credit = { ...old, revokedAt: null };
  delete fresh.replacedBy;
  await issueCredit(newCode_, fresh);
  return (await creditFor(newCode_)) ?? fresh;
}

/** The buyer asked us to erase their data: no reminder will be sent (the movies they paid for stay usable). */
export async function forgetCreditEmail(code: string): Promise<void> {
  await edit(code, (c) => (c.email ? { ...c, email: "" } : null));
}

const needsReminder = (c: Credit, now: number) => {
  const left = Date.parse(c.expiresAt) - now;
  return !c.revokedAt && !c.remindedAt && !!c.email && remaining(c) > 0 && left > 0 && left <= REMIND_DAYS * 86_400_000;
};

/**
 * Credits with movies left that run out within REMIND_DAYS and haven't been reminded, with the order whose outbox
 * sends the reminder. Reading marks nothing: queue the email first (the outbox holds it once, whoever queues it),
 * then markReminded, so a failure in between is made up for by the next run.
 */
export async function creditsToRemind(now = Date.now()): Promise<{ id: string; source: string }[]> {
  const raw = await kv().get(LIST);
  const hashes = raw ? (JSON.parse(raw) as string[]) : [];
  const due: { id: string; source: string }[] = [];
  for (const id of hashes) {
    const raw = await kv().get(`credit:${id}`);
    const c = raw ? (JSON.parse(raw) as Credit) : null;
    if (c && needsReminder(c, now)) due.push({ id, source: c.source });
  }
  return due;
}

/** The reminder is safely in the order's outbox: this credit (its id from creditsToRemind) is done. */
export async function markReminded(id: string, now = new Date()): Promise<void> {
  await editKey(`credit:${id}`, (c) => (c.remindedAt ? null : { ...c, remindedAt: now.toISOString() }));
}

// ——— Gift cards (task 15): the QR link on the card and the buyer's key for replacing a lost card ———

const CARD = (token: string) => `gift-card:${token}`;
const MANAGE = (key: string) => `gift-manage:${key}`;
export const TOKEN = /^[A-Za-z0-9_-]{24}$/;
export const newToken = () => randomBytes(18).toString("base64url");
const LINK_TTL = 14 * 30 * 24 * 3600; // longer than a code's year

/** Points a card's QR token and the buyer's key at the gift purchase (idempotent). */
export async function linkGift(orderId: string, card: string, manage: string): Promise<void> {
  await kv().set(CARD(card), orderId, { onlyIfAbsent: true, ttlSeconds: LINK_TTL });
  await kv().set(MANAGE(manage), orderId, { onlyIfAbsent: true, ttlSeconds: LINK_TTL });
}

export const orderForCard = async (token: string) => (TOKEN.test(token) ? kv().get(CARD(token)) : null);
export const orderForManage = async (key: string) => (TOKEN.test(key) ? kv().get(MANAGE(key)) : null);
/** A replaced card's QR link stops working. */
export const dropCard = (token: string) => kv().del(CARD(token));

/** How an order names the code that paid for it: its kind and a short hash, never the code itself. */
export const codeRef = (code: string) => `${code.split("-")[0]}-${hash(code).slice(0, 12)}`;
