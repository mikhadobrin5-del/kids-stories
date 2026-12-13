import "server-only";
import { Resend } from "resend";
import { kv } from "@/lib/kv";
import { BRAND, MOVIE, OFFERS, SUPPORT_EMAIL, usd } from "@/lib/offers";
import { type Order, orderNumber } from "@/lib/orders";
import { toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// What happens once an order is paid. Called exactly once per order (by the webhook request that moved it to
// "paid"); each email is additionally claimed with set-if-absent, so a retry can never send it twice.
// Emails go out only when Resend is configured (never on Preview deployments without RESEND_API_KEY).

const WEEK = 7 * 24 * 3600;

const dueText = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" }).format(new Date(iso))
    : `within ${MOVIE.deliveryHours} hours`;

export function paidEmail(order: Order, site: string): { subject: string; text: string } {
  const story = getStory(order.story);
  const num = orderNumber(order.id);
  return {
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
export async function studioEmail(order: Order): Promise<{ subject: string; text: string }> {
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
      ...order.sceneRefs.map((r, i) => link(`Scene ${i + 1}`, r)),
    ])),
  ];
  return { subject: `New order ${orderNumber(order.id)}: ${story?.title ?? order.story}`, text: lines.join("\n") };
}

async function sendOnce(order: Order, kind: string, to: string, mail: { subject: string; text: string }) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM || !to) return;
  if (!(await kv().set(`email:${order.id}:${kind}`, new Date().toISOString(), { onlyIfAbsent: true, ttlSeconds: 400 * 24 * 3600 }))) return;
  await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: process.env.EMAIL_FROM,
    to,
    subject: mail.subject,
    text: mail.text,
    ...(SUPPORT_EMAIL ? { replyTo: SUPPORT_EMAIL } : {}),
  });
}

export async function notifyPaid(order: Order) {
  // Our own log: the order id and story only, no child's details.
  console.log(`order paid ${order.id} story=${order.story} offer=${order.offer} due=${order.dueAt}`);
  const site = process.env.NEXT_PUBLIC_SITE_URL || "";
  await Promise.all([
    sendOnce(order, "studio-new-order", process.env.ORDERS_EMAIL ?? "", await studioEmail(order)),
    sendOnce(order, "customer-paid", order.email, paidEmail(order, site)),
  ]);
}
