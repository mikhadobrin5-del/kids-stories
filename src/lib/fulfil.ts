import "server-only";
import { Resend } from "resend";
import { BRAND, MOVIE, OFFERS, SUPPORT_EMAIL, usd } from "@/lib/offers";
import { type Order, type OutboxItem, type OutboxKind, getOrder, orderNumber, updateOrder } from "@/lib/orders";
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

export function paidEmail(order: Order, site: string): Mail {
  const story = getStory(order.story);
  const num = orderNumber(order.id);
  return {
    to: order.email,
    subject: `Payment received · ${num}`,
    text:
      `Thank you! We received your payment.\n\n` +
      `Order: ${num}\n` +
      `You paid ${usd(order.amountCents)} (${order.currency.toUpperCase()}) for: ${story?.title ?? "your movie"}, personalized movie for ${order.childName}.\n` +
      `What you get: ${MOVIE.length.toLowerCase()}, ${MOVIE.scenes.toLowerCase()}, ${MOVIE.voice.toLowerCase()}, with music. ${MOVIE.format}.\n` +
      `Your movie is due by ${dueText(order.dueAt)}.\n` +
      `Track your order: ${site}/success?order=${order.id}\n\n` +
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

async function compose(order: Order, kind: OutboxKind): Promise<Mail> {
  if (kind === "customer-paid") return paidEmail(order, process.env.NEXT_PUBLIC_SITE_URL || "");
  if (kind === "studio-duplicate-payment") return duplicateEmail(order);
  return studioEmail(order);
}

const due = (item: OutboxItem, now: number) => item.status === "pending" || (item.status === "sending" && item.leaseUntil < now);

/** Sends every email this order owes. Returns how many were sent by this call. */
export async function flushOutbox(orderId: string): Promise<number> {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return 0;
  const order = await getOrder(orderId);
  if (!order) return 0;
  let sent = 0;
  for (const snapshot of order.outbox) {
    const { kind } = snapshot;
    const now = Date.now();
    if (!due(snapshot, now)) continue;
    // Compose once; the lease below stores it, and a message already stored by an earlier attempt always wins.
    const composed = snapshot.mail ?? (await compose(order, kind));
    // Lease the item: only one flush sends it.
    const leased = await updateOrder(orderId, (o) => {
      const item = o.outbox.find((x) => x.kind === kind);
      if (!item || !due(item, now)) return null;
      Object.assign(item, { status: "sending", leaseUntil: now + LEASE_MS, attempts: item.attempts + 1, mail: item.mail ?? composed });
      return o;
    });
    if (!leased?.changed) continue;
    const mail = leased.order.outbox.find((x) => x.kind === kind)?.mail ?? composed;
    let error = "";
    if (!mail.to) error = "no recipient configured";
    else {
      const r = await new Resend(process.env.RESEND_API_KEY)
        .emails.send(
          { from: process.env.EMAIL_FROM, to: mail.to, subject: mail.subject, text: mail.text, ...(SUPPORT_EMAIL ? { replyTo: SUPPORT_EMAIL } : {}) },
          { idempotencyKey: `${orderId}:${kind}` },
        )
        .catch((e: unknown) => ({ data: null, error: { message: e instanceof Error ? e.message : String(e) } }));
      if (r.error) error = r.error.message || "send failed";
    }
    await updateOrder(orderId, (o) => {
      const item = o.outbox.find((x) => x.kind === kind);
      if (!item || item.status !== "sending") return null;
      if (error) Object.assign(item, { status: item.attempts >= MAX_ATTEMPTS ? "failed" : "pending", leaseUntil: 0, lastError: error });
      else Object.assign(item, { status: "sent", leaseUntil: 0, lastError: "", sentAt: new Date().toISOString(), mail: null });
      return o;
    });
    if (error) console.error(`order ${orderId}: email ${kind} failed (attempt ${leased.order.outbox.find((x) => x.kind === kind)?.attempts})`, error);
    else sent++;
  }
  return sent;
}
