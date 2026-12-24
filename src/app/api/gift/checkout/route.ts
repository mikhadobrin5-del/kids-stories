import { openSession } from "@/lib/checkout";
import { CONSENT_VERSION } from "@/lib/consent";
import { GiftInput } from "@/lib/gift";
import { guard } from "@/lib/guard";
import { GIFTS_ENABLED } from "@/lib/offers";
import { orderForDraft } from "@/lib/orders";
import { CLOSED_NOTE, sales } from "@/lib/sales";
import { siteUrl } from "@/lib/stripe";

// Task 15: buy a movie as a gift, without a photo. The buyer gets a code and a card with a QR link; whoever receives
// it makes the free preview with their child's photo and uses the code on the order step.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  const state = sales();
  if (!GIFTS_ENABLED || !state.open) return Response.json({ error: CLOSED_NOTE, code: "payments_off" }, { status: 503 });
  const parsed = GiftInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Please fill in who the gift is from and for (no links), and your email." }, { status: 400 });
  const g = parsed.data;
  try {
    const order = await orderForDraft(
      g.giftId,
      {
        story: "",
        offer: "gift",
        childName: g.to,
        age: null,
        relationship: "",
        look: "real",
        email: g.email,
        photoRefs: [],
        avatarRef: "",
        sceneRefs: [],
        nameCheck: null,
        gift: { from: g.from, to: g.to, message: g.message },
      },
      CONSENT_VERSION,
    );
    // This tab's id already bought a gift (or its payment is on its way): the browser starts a new purchase.
    if (order.status !== "checkout" && order.status !== "payment_failed") return Response.json({ error: "Please try again.", code: "new_gift" }, { status: 409 });
    return Response.json(await openSession(order, siteUrl(request)));
  } catch (e) {
    console.error("gift checkout failed", e);
    return Response.json({ error: "Checkout is unavailable right now. Please try again." }, { status: 502 });
  }
}
