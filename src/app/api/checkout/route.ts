import { z } from "zod";
import { isFalUrl } from "@/lib/ai";
import { BRAND, OFFERS } from "@/lib/offers";
import { getStory } from "@/lib/stories";
import { siteUrl, stripe } from "@/lib/stripe";

const falUrl = z.string().max(450).refine(isFalUrl, "invalid url");

const Order = z.object({
  story: z.string(),
  offer: z.enum(["single", "pack3"]),
  childName: z.string().trim().min(1).max(40),
  relationship: z.string().max(40),
  occasion: z.string().max(40),
  email: z.email().max(200),
  photoUrl: falUrl,
  avatarUrl: falUrl,
  sceneUrls: z.array(falUrl).max(5),
});

// Creates a Stripe Checkout session. The whole order lives in the session metadata,
// so the MVP needs no database: the Stripe dashboard is the order list.
export async function POST(request: Request) {
  const parsed = Order.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Some order details are missing." }, { status: 400 });
  const o = parsed.data;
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
        photo_url: o.photoUrl,
        avatar_url: o.avatarUrl,
        ...Object.fromEntries(o.sceneUrls.map((u, i) => [`scene_${i + 1}`, u])),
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
