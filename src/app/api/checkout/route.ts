import { z } from "zod";
import { CONSENT_VERSION } from "@/lib/consent";
import { guard } from "@/lib/guard";
import { BRAND, MOVIE, OFFERS, onSale } from "@/lib/offers";
import { DRAFT_ID, PAID, orderForDraft, orderNumber, updateOrder } from "@/lib/orders";
import { CLOSED_NOTE, sales } from "@/lib/sales";
import { isRef } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { siteUrl, stripe } from "@/lib/stripe";

const ref = z.string().refine(isRef, "invalid asset");

const Order = z.object({
  draftId: z.string().regex(DRAFT_ID),
  story: z.string(),
  offer: z.enum(["single", "pack3"]),
  childName: z.string().trim().min(1).max(40),
  relationship: z.string().max(40),
  age: z.number().min(0.5).max(14).nullable().default(null),
  email: z.email().max(200),
  consent: z.literal(true),
  consentVersion: z.string().max(20),
  photoRefs: z.array(ref).min(1).max(4),
  look: z.enum(["real", "toon"]).default("real"),
  avatarRef: ref,
  sceneRefs: z.array(ref).min(1).max(8),
});

/** A Checkout Session we can still send the family to (Stripe lets it live at least 30 minutes; keep a margin). */
const stillOpen = (expiresAt: number, now: number) => expiresAt * 1000 - now > 2 * 60_000;

// Starts (or resumes) payment for one order.
// - The order is created here, in our store, before Stripe is involved; Stripe gets only its id and the price.
// - Repeated clicks, two tabs or a back button reuse the same order and the same open Checkout Session.
// - Closed sales never reach Stripe.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  const state = sales();
  if (!state.open) {
    return Response.json(
      { error: `${CLOSED_NOTE} Your preview is saved on this device.`, code: state.reason === "paused" ? "paused" : "payments_off" },
      { status: 503 },
    );
  }
  const parsed = Order.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Some order details are missing." }, { status: 400 });
  const o = parsed.data;
  if (!onSale(o.offer)) return Response.json({ error: "That option isn't available right now." }, { status: 400 });
  if (o.consentVersion !== CONSENT_VERSION) return Response.json({ error: "Please confirm the photo permission again.", code: "consent" }, { status: 400 });
  const story = getStory(o.story);
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });

  try {
    const order = await orderForDraft(
      o.draftId,
      {
        story: story.slug,
        offer: o.offer,
        childName: o.childName,
        age: o.age,
        relationship: o.relationship,
        look: o.look,
        email: o.email,
        photoRefs: o.photoRefs,
        avatarRef: o.avatarRef,
        sceneRefs: o.sceneRefs,
      },
      CONSENT_VERSION,
    );
    if (PAID.has(order.status) || order.status === "payment_pending") {
      return Response.json({ orderId: order.id, status: order.status, url: `/success?order=${order.id}` });
    }

    const now = Date.now();
    if (order.stripe.sessionUrl && stillOpen(order.stripe.expiresAt, now)) {
      return Response.json({ orderId: order.id, status: order.status, url: order.stripe.sessionUrl });
    }

    // A new session for this order. Concurrent requests use the same attempt number, so Stripe's idempotency key
    // hands them the same session instead of a second one.
    const attempt = order.stripe.attempt + 1;
    const offer = OFFERS[order.offer];
    const base = siteUrl(request);
    const session = await stripe().checkout.sessions.create(
      {
        mode: "payment",
        customer_email: order.email,
        client_reference_id: order.id,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: order.currency,
              unit_amount: order.amountCents,
              product_data: {
                name: `${story.title}: personalized movie`,
                description: `${MOVIE.length}, ${MOVIE.scenes.toLowerCase()}, narrated, with music. ${MOVIE.format}. Delivered within ${MOVIE.deliveryHours} hours. Order ${orderNumber(order.id)}.`,
              },
            },
          },
        ],
        metadata: { order_id: order.id, offer: offer.key, brand: BRAND },
        payment_intent_data: { metadata: { order_id: order.id } },
        expires_at: Math.floor(now / 1000) + 30 * 60,
        success_url: `${base}/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${base}/create/${story.slug}?cancelled=1`,
      },
      { idempotencyKey: `checkout:${order.id}:${attempt}` },
    );
    await updateOrder(order.id, (cur) =>
      cur.stripe.attempt >= attempt && cur.stripe.sessionId === session.id
        ? null
        : { ...cur, stripe: { ...cur.stripe, sessionId: session.id, sessionUrl: session.url ?? "", expiresAt: session.expires_at, attempt } },
    );
    return Response.json({ orderId: order.id, status: order.status, url: session.url });
  } catch (e) {
    console.error("checkout failed", e);
    return Response.json({ error: "Checkout is unavailable right now. Please try again." }, { status: 502 });
  }
}
