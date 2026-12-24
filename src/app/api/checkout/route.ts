import { trackPriceCheckout, trackStage } from "@/lib/analytics";
import { openSession, readOrderInput } from "@/lib/checkout";
import { CONSENT_VERSION } from "@/lib/consent";
import type { PriceGroup } from "@/lib/experiment";
import { guard } from "@/lib/guard";
import { packPriceFor } from "@/lib/offers";
import { orderForDraft } from "@/lib/orders";
import { dropOrderOfDeletedPreview } from "@/lib/privacy";
import { CLOSED_NOTE, liveMode, sales } from "@/lib/sales";
import { siteUrl } from "@/lib/stripe";

// A preview's order step: the order (one per preview and offer) and its Stripe Checkout Session.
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
  const body = (await request.json().catch(() => null)) as { packPrice?: unknown } | null;
  try {
    const input = await readOrderInput(body);
    if (!input.ok) return input.response;
    // The pack's price test (task 14): the pack price this family was shown, if it is one of the prices on test. The
    // order remembers the group whatever it buys (the test compares money per visitor); only a pack is charged it.
    const shown = packPriceFor(body?.packPrice);
    const group = shown ? (`p${shown}` as PriceGroup) : null;
    const order = await orderForDraft(
      input.draftId,
      { ...input.content, ...(group ? { priceVariant: group } : {}) },
      CONSENT_VERSION,
      new Date(),
      input.content.offer === "pack3" && shown ? shown : undefined,
    );
    // Deleted while this click was on its way (after the check above): the order must not be paid for.
    if (await dropOrderOfDeletedPreview(order)) return Response.json({ error: "This preview was deleted. Please start a new one.", code: "deleted" }, { status: 410 });
    const reply = await openSession(order, siteUrl(request));
    await trackStage("checkout", input.draftId, liveMode() ? "live" : "test"); // anonymous: a keyed hash of the draft id
    if (group) await trackPriceCheckout(input.draftId, group, liveMode() ? "live" : "test");
    return Response.json(reply);
  } catch (e) {
    console.error("checkout failed", e);
    return Response.json({ error: "Checkout is unavailable right now. Please try again." }, { status: 502 });
  }
}
