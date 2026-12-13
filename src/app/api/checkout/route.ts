import { z } from "zod";
import { guard } from "@/lib/guard";
import { isRef } from "@/lib/storage";
import { BRAND, OFFERS, onSale } from "@/lib/offers";
import { CLOSED_NOTE, sales } from "@/lib/sales";
import { getStory } from "@/lib/stories";
import { siteUrl, stripe } from "@/lib/stripe";

const ref = z.string().refine(isRef, "invalid asset");

const Order = z.object({
  story: z.string(),
  offer: z.enum(["single", "pack3"]),
  childName: z.string().trim().min(1).max(40),
  relationship: z.string().max(40),
  occasion: z.string().max(40).default(""),
  age: z.number().min(0.5).max(14).nullable().default(null),
  email: z.email().max(200),
  photoRefs: z.array(ref).min(1).max(4),
  look: z.enum(["real", "toon"]).default("real"),
  avatarRef: ref,
  sceneRefs: z.array(ref).max(8),
});

// Creates a Stripe Checkout session. The whole order lives in the session metadata,
// so the MVP needs no database: the Stripe dashboard is the order list.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  // Closed sales never reach Stripe: no session, no payment.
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
  const story = getStory(o.story);
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });
  const offer = OFFERS[o.offer];
  const base = siteUrl(request);

  try {
    const session = await stripe().checkout.sessions.create({
      mode: "payment",
      customer_email: o.email,
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: "usd",
            unit_amount: offer.priceCents,
            product_data: {
              name: `${story.title} starring ${o.childName}`,
              description:
                offer.movies > 1
                  ? `${offer.movies} personalized animated movies. Pick the other stories after checkout.`
                  : "Personalized animated movie, delivered by email.",
            },
          },
        },
      ],
      metadata: {
        brand: BRAND,
        story: story.slug,
        offer: offer.key,
        child_name: o.childName,
        relationship: o.relationship,
        occasion: o.occasion,
        age: o.age === null ? "" : String(o.age),
        look: o.look,
        ...Object.fromEntries(o.photoRefs.map((u, i) => [i ? `photo_${i + 1}` : "photo", u])),
        avatar: o.avatarRef,
        ...Object.fromEntries(o.sceneRefs.map((u, i) => [`scene_${i + 1}`, u])),
      },
      allow_promotion_codes: true,
      success_url: `${base}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${base}/create/${story.slug}?cancelled=1`,
    });
    return Response.json({ url: session.url });
  } catch (e) {
    console.error("checkout failed", e);
    return Response.json({ error: "Checkout is unavailable right now. Please try again." }, { status: 502 });
  }
}
