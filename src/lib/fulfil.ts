import "server-only";
import { Resend } from "resend";
import { BRAND, FAMILY_ENABLED, MOVIE, OFFERS, SUPPORT_EMAIL, usd } from "@/lib/offers";
import { type Order, type OutboxItem, getOrder, itemKey, orderNumber, updateOrder } from "@/lib/orders";
import { creditFor, remaining } from "@/lib/credits";
import { familyLink } from "@/lib/family";
import { toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Order emails go through the order's outbox. The event that makes an email due (payment confirmed) adds it in the
// same atomic update, so it can't be lost; flushOutbox() then sends whatever is due. It is safe to call any number of
// times from anywhere (the webhook after its response, the order status page, the team's tools):
// - an item is leased before sending, so two flushes don't send it twice;
// - Resend gets an idempotency key per order and kind, so a retry after a lost answer doesn't send it twice either;
// - a failed send goes back to "pending" with the error and is retried by the next flush (up to MAX_ATTEMPTS).
// Without RESEND_API_KEY + EMAIL_FROM nothing is sent and items stay pending (Preview deployments, tests).

const WEEK = 7 * 24 * 3600;
const LEASE_MS = 60_000;
export const MAX_ATTEMPTS = 8;

const dueText = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date(iso))
    : `within ${MOVIE.deliveryHours} hours`;

type Mail = { to: string; subject: string; text: string };

const validUntil = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(iso));
const yearFrom = (iso: string | null) => {
  const d = new Date(iso ?? Date.now());
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return validUntil(d.toISOString());
};

/** Task 15: the gift buyer's receipt, with the code and the card to print or send. */
function giftEmail(order: Order, site: string): Mail {
  const num = orderNumber(order.id);
  return {
    to: order.email,
    subject: `Your movie gift for ${order.gift?.to ?? order.childName} · ${num}`,
    text:
      `Thank you! We received your payment of ${usd(order.amountCents)} for a personalized movie gift.\n\n` +
      `Gift code: ${order.credit?.code ?? ""}\n` +
      `Valid until ${yearFrom(order.paidAt)}, for one personalized animated movie in any of our stories.\n\n` +
      `Print the card or send its link: ${site}/gift/card?k=${order.credit?.manage ?? ""}\n` +
      `(Keep this email: the same page lets you replace a lost card. The old code and QR link then stop working.)\n\n` +
      `How it works for ${order.gift?.to ?? "them"}: scan the QR code or open the link on the card, pick a story, add a photo for the free preview, ` +
      `and enter the code on the order step. A parent or guardian confirms the photo permission there.\n\n` +
      `Order: ${num}. If the code hasn't been used, you can ask for a full refund within ${MOVIE.refundDays} days. ` +
      `Questions? Reply to this email${SUPPORT_EMAIL ? ` or write to ${SUPPORT_EMAIL}` : ""}.\n\n— ${BRAND}`,
  };
}

export function paidEmail(order: Order, site: string): Mail {
  if (order.offer === "gift") return giftEmail(order, site);
  const story = getStory(order.story);
  const num = orderNumber(order.id);
  const paid = order.paidWith
    ? `Your movie code paid for: ${story?.title ?? "your movie"}, personalized movie for ${order.childName}.\n`
    : `You paid ${usd(order.amountCents)} (${order.currency.toUpperCase()}) for: ${story?.title ?? "your movie"}, personalized movie for ${order.childName}.\n`;
  const pack =
    order.offer === "pack3" && order.credit
      ? `Your 3-movie pack: this movie plus 2 more. Your pack code: ${order.credit.code}\n` +
        `Use it on the order step of any story, for any of your children (a parent or guardian confirms the photo permission each time). ` +
        `Valid until ${yearFrom(order.paidAt)}.\n\n`
      : "";
  return {
    to: order.email,
    subject: `Payment received · ${num}`,
    text:
      `Thank you! We received your payment.\n\n` +
      `Order: ${num}\n` +
      paid +
      `What you get: ${MOVIE.length.toLowerCase()}, ${MOVIE.scenes.toLowerCase()}, ${MOVIE.voice.toLowerCase()}, with music. ${MOVIE.format}.\n` +
      `Your movie is due by ${dueText(order.dueAt)}.\n` +
      `Track your order: ${site}/success?order=${order.id}\n\n` +
      pack +
      `One-time payment. If you're unhappy, reply within ${MOVIE.refundDays} days of delivery with your order number. ` +
      `We can fix it or issue a full refund to your original payment method, whichever you prefer. ` +
      `If we can't deliver, you'll receive a full refund. Your statutory rights are unaffected.\n\n` +
      `Questions? Reply to this email${SUPPORT_EMAIL ? ` or write to ${SUPPORT_EMAIL}` : ""}.\n\n— ${BRAND}`,
  };
}

/** The studio's work order: every photo and painted scene, as links valid for 7 days. */
export async function studioEmail(order: Order): Promise<Mail> {
  const story = getStory(order.story);
  const link = async (label: string, ref: string) => `${label}: ${await toUrl(ref, WEEK).catch(() => ref)}`;
  const lines = [
    `Order: ${orderNumber(order.id)} (${order.id})`,
    `Paid: ${usd(order.amountCents)} ${order.currency.toUpperCase()} · ${OFFERS[order.offer].label}`,
    `Due: ${dueText(order.dueAt)}`,
    `Story: ${story?.title ?? order.story} · look: ${order.look}`,
    `Child: ${order.childName}${order.age ? `, ${order.age} y.o.` : ""} (${order.relationship})`,
    `Customer: ${order.email}`,
    `Consent: version ${order.consent.version} at ${order.consent.at}`,
    ...(await Promise.all([
      ...order.photoRefs.map((r, i) => link(`Photo ${i + 1}`, r)),
      link("Hero portrait", order.avatarRef),
      ...order.sceneRefs.map((r, i) => (r ? link(`Scene ${i + 1}`, r) : Promise.resolve(`Scene ${i + 1}: not painted in the preview (production paints it)`))),
    ])),
  ];
  return { to: process.env.ORDERS_EMAIL ?? "", subject: `New order ${orderNumber(order.id)}: ${story?.title ?? order.story}`, text: lines.join("\n") };
}

function duplicateEmail(order: Order): Mail {
  return {
    to: process.env.ORDERS_EMAIL ?? "",
    subject: `ACTION: duplicate payment on ${orderNumber(order.id)}`,
    text:
      `Order ${orderNumber(order.id)} (${order.id}) was paid by session ${order.stripe.paidSession}, ` +
      `and these sessions also took money: ${order.stripe.duplicates.join(", ")}.\nRefund the duplicates in Stripe.`,
  };
}

const site = () => process.env.NEXT_PUBLIC_SITE_URL || "";
const signoff = () => `\n\nQuestions? Reply to this email${SUPPORT_EMAIL ? ` or write to ${SUPPORT_EMAIL}` : ""}.\n\n— ${BRAND}`;

/** The movie is ready (or fixed), or the family asked for its link again. Null when there is no live link. */
export function movieEmail(order: Order, item: OutboxItem, s = site()): Mail | null {
  const token = order.delivery && !order.delivery.revokedAt ? order.delivery.token : "";
  if (!token || !order.email || order.erasedAt) return null;
  const num = orderNumber(order.id);
  const title = getStory(order.story)?.title ?? "your movie";
  const again = item.kind === "customer-link";
  // A "ready" email for a later version than one already delivered means the team fixed the movie.
  const version = (x: OutboxItem) => Number(itemKey(x).split(":v")[1]) || 0;
  const fixed = !again && order.outbox.some((x) => x.kind === "customer-delivered" && version(x) < version(item));
  const subject = again ? `Your movie link · ${num}` : fixed ? `Your updated movie is ready · ${num}` : `Your movie is ready · ${num}`;
  const lead = again
    ? `Here's the private link to ${order.childName}'s movie again.`
    : fixed
      ? `We've fixed ${order.childName}'s movie. The updated version is ready.`
      : `${order.childName}'s movie "${title}" is ready!`;
  return {
    to: order.email,
    subject,
    text:
      `${lead}\n\nWatch and download it here: ${s}/watch?t=${token}\n` +
      `The link is private: share it only with people you trust. If it gets out, reply and we'll replace it.\n` +
      (FAMILY_ENABLED ? `All your movies and their pictures in one place: ${s}/family\n` : "") +
      `\n` +
      `Not quite right? Reply within ${MOVIE.refundDays} days of delivery with your order number (${num}), ` +
      `and we'll fix it or refund you in full, whichever you prefer.` +
      signoff(),
  };
}

const STAGE: Partial<Record<Order["status"], string>> = {
  paid: "paid, waiting for production",
  queued: "paid, waiting for production",
  rendering: "in production",
  review: "in final review",
  ready: "ready, about to be delivered",
  delivered: "delivered",
};

/** "Find my order": the order's status page, and the movie's link if it was delivered. Only to the order's address. */
export function lookupEmail(order: Order, s = site()): Mail | null {
  if (!order.email || order.erasedAt) return null;
  const num = orderNumber(order.id);
  const title = getStory(order.story)?.title ?? "your movie";
  const token = order.status === "delivered" && order.delivery && !order.delivery.revokedAt ? order.delivery.token : "";
  return {
    to: order.email,
    subject: `Your order · ${num}`,
    text:
      `You asked us to find your order. Here it is.\n\n` +
      `Order ${num}: "${title}" starring ${order.childName}, ${STAGE[order.status] ?? order.status}.\n` +
      `Order status: ${s}/success?order=${order.id}\n` +
      (token ? `Watch and download the movie: ${s}/watch?t=${token}\n` : "") +
      `\nDidn't ask for this? You can ignore this email: we only send it to the address the order was placed with.` +
      signoff(),
  };
}

/** "My movies": the one-time sign-in link, only to the address the orders were placed with. */
export async function familyEmail(order: Order, s = site()): Promise<Mail | null> {
  if (!order.email || order.erasedAt) return null;
  return {
    to: order.email,
    subject: "Your link to My movies",
    text:
      `Open your movies here: ${s}/family?k=${await familyLink(order.email)}\n\n` +
      `The link works once, for the next 24 hours. After that this device stays signed in for 30 days, and you can always ask for a new link.\n\n` +
      `Didn't ask for this? You can ignore this email: nobody can open the page without it.` +
      signoff(),
  };
}

/** The promised deadline passed before delivery. */
export function delayEmail(order: Order): Mail | null {
  if (!order.email || order.erasedAt) return null;
  const num = orderNumber(order.id);
  return {
    to: order.email,
    subject: `A short delay with your movie · ${num}`,
    text:
      `We're sorry: ${order.childName}'s movie is taking longer than the ${MOVIE.deliveryHours} hours we promised. ` +
      `We're working on it and will email you the link as soon as it's ready.\n\n` +
      `If you'd rather not wait, reply to this email and we'll refund you in full (${usd(order.amountCents)}) right away.\n` +
      `Order: ${num}` +
      signoff(),
  };
}

/** A refund reached Stripe's "succeeded". */
export function refundEmail(order: Order, item: OutboxItem): Mail | null {
  const refundId = itemKey(item).split(":")[1] ?? "";
  const refund = order.refunds?.find((r) => r.id === refundId);
  if (!refund || !order.email || order.erasedAt) return null;
  const num = orderNumber(order.id);
  const full = order.status === "refunded";
  return {
    to: order.email,
    subject: `Refund issued · ${num}`,
    text:
      `We've refunded ${usd(refund.amountCents)} (${refund.currency.toUpperCase()}) for order ${num} to your original payment method. ` +
      `Banks usually show it within 5–10 business days.` +
      (full ? `\n\nThe movie's private link has been turned off.` : "") +
      signoff(),
  };
}

function studioNote(order: Order, item: OutboxItem): Mail {
  const num = orderNumber(order.id);
  const to = process.env.ORDERS_EMAIL ?? "";
  const ref = itemKey(item).split(":")[1] ?? "";
  if (item.kind === "studio-late")
    return { to, subject: `LATE: ${num} is past its deadline`, text: `Order ${num} (${order.id}) was due ${dueText(order.dueAt)} and is "${order.status}". Deliver it now or refund it.` };
  if (item.kind === "studio-refund-failed") {
    const r = order.refunds?.find((x) => x.id === ref);
    return { to, subject: `ACTION: refund failed on ${num}`, text: `Refund ${ref} for order ${num} (${order.id}) is "${r?.status ?? "failed"}". Check it in Stripe and refund again from the desk.` };
  }
  const d = order.disputes?.find((x) => x.id === ref);
  return {
    to,
    subject: `ACTION: dispute on ${num}`,
    text: `The family's bank opened dispute ${ref} on order ${num} (${order.id}): ${usd(d?.amountCents ?? order.amountCents)}, reason "${d?.reason ?? "?"}". Respond in Stripe before its deadline.`,
  };
}

/** Tasks 14–15: a code with movies left runs out within a month (sent once, by the daily cron). */
export async function creditReminderEmail(order: Order, s = site()): Promise<Mail | null> {
  const c = order.credit ? await creditFor(order.credit.code) : null;
  if (!c || !c.email || c.revokedAt || !remaining(c)) return null;
  const n = remaining(c);
  return {
    to: c.email,
    subject: `Your ${c.kind === "gift" ? "movie gift" : "movie pack"} expires ${validUntil(c.expiresAt)}`,
    text:
      `A friendly reminder: ${n === 1 ? "one movie is" : `${n} movies are`} still waiting on your ${c.kind === "gift" ? "gift" : "pack"} code, ` +
      `valid until ${validUntil(c.expiresAt)}.\n\n` +
      (c.kind === "gift" && order.credit?.manage
        ? `If it was a gift, maybe nudge ${order.gift?.to ?? "them"}? The card: ${s}/gift/card?k=${order.credit.manage}\n\n`
        : `Pick a story at ${s}, make the free preview and enter your code on the order step.\n\n`) +
      `Questions? Reply to this email${SUPPORT_EMAIL ? ` or write to ${SUPPORT_EMAIL}` : ""}.\n\n— ${BRAND}`,
  };
}

/** The message for an outbox item, or null when it no longer applies (link revoked, data erased). */
async function compose(order: Order, item: OutboxItem): Promise<Mail | null> {
  switch (item.kind) {
    case "customer-paid":
      return order.email ? paidEmail(order, site()) : null;
    case "studio-duplicate-payment":
      return duplicateEmail(order);
    case "studio-new-order":
      return studioEmail(order);
    case "customer-delivered":
    case "customer-link":
      return movieEmail(order, item);
    case "customer-delay":
      return delayEmail(order);
    case "customer-refunded":
      return refundEmail(order, item);
    case "customer-lookup":
      return lookupEmail(order);
    case "customer-family":
      return familyEmail(order);
    case "customer-credit-reminder":
      return creditReminderEmail(order);
    default:
      return studioNote(order, item);
  }
}

const due = (item: OutboxItem, now: number) => item.status === "pending" || (item.status === "sending" && item.leaseUntil < now);

/** Sends every email this order owes. Returns how many were sent by this call. */
export async function flushOutbox(orderId: string): Promise<number> {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return 0;
  const order = await getOrder(orderId);
  if (!order) return 0;
  let sent = 0;
  for (const snapshot of order.outbox) {
    const key = itemKey(snapshot);
    const find = (o: Order) => o.outbox.find((x) => itemKey(x) === key);
    const now = Date.now();
    if (!due(snapshot, now)) continue;
    // Compose once; the lease below stores it, and a message already stored by an earlier attempt always wins.
    const composed = snapshot.mail ?? (await compose(order, snapshot));
    if (!composed) {
      // Nothing to send any more (e.g. the link was revoked or the data erased before it went out).
      await updateOrder(orderId, (o) => {
        const item = find(o);
        if (!item || !due(item, now)) return null;
        Object.assign(item, { status: "failed", leaseUntil: 0, lastError: "no longer applies" });
        return o;
      });
      continue;
    }
    // Lease the item: only one flush sends it.
    const leased = await updateOrder(orderId, (o) => {
      const item = find(o);
      if (!item || !due(item, now)) return null;
      Object.assign(item, { status: "sending", leaseUntil: now + LEASE_MS, attempts: item.attempts + 1, mail: item.mail ?? composed });
      return o;
    });
    if (!leased?.changed) continue;
    const mail = find(leased.order)?.mail ?? composed;
    let error = "";
    if (!mail.to) error = "no recipient configured";
    else {
      const r = await new Resend(process.env.RESEND_API_KEY)
        .emails.send(
          { from: process.env.EMAIL_FROM, to: mail.to, subject: mail.subject, text: mail.text, ...(SUPPORT_EMAIL ? { replyTo: SUPPORT_EMAIL } : {}) },
          { idempotencyKey: `${orderId}:${key}` },
        )
        .catch((e: unknown) => ({ data: null, error: { message: e instanceof Error ? e.message : String(e) } }));
      if (r.error) error = r.error.message || "send failed";
    }
    await updateOrder(orderId, (o) => {
      const item = find(o);
      if (!item || item.status !== "sending") return null;
      if (error) Object.assign(item, { status: item.attempts >= MAX_ATTEMPTS ? "failed" : "pending", leaseUntil: 0, lastError: error });
      else Object.assign(item, { status: "sent", leaseUntil: 0, lastError: "", sentAt: new Date().toISOString(), mail: null });
      return o;
    });
    if (error) console.error(`order ${orderId}: email ${key} failed (attempt ${find(leased.order)?.attempts})`, error);
    else sent++;
  }
  return sent;
}
