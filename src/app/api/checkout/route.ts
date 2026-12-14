import { z } from "zod";
import { NAME_HINT, cleanName } from "@/lib/names";
import { recordingSays } from "@/lib/name-recording";
import { cleanDedication, cleanSaying } from "@/lib/voice-check";
import { trackStage } from "@/lib/analytics";
import { CONSENT_VERSION } from "@/lib/consent";
import { guard } from "@/lib/guard";
import type Stripe from "stripe";
import { BRAND, MOVIE, onSale } from "@/lib/offers";
import { DRAFT_ID, type Order, PAID, getOrder, orderForDraft, orderNumber, updateOrder } from "@/lib/orders";
import { dropOrderOfDeletedPreview, previewDeleted } from "@/lib/privacy";
import { CLOSED_NOTE, liveMode, sales } from "@/lib/sales";
import { isRef } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { siteUrl, stripe } from "@/lib/stripe";

const ref = z.string().refine(isRef, "invalid asset");

const Order = z.object({
  draftId: z.string().regex(DRAFT_ID),
  story: z.string(),
  offer: z.enum(["single", "pack3"]),
  // Q02: any alphabet, phone punctuation normalized; the same rule as the form and the narrator.
  childName: z.string().max(200).transform((v, ctx) => cleanName(v) ?? (ctx.addIssue({ code: "custom", message: NAME_HINT }), z.NEVER)),
  relationship: z.string().max(40),
  age: z.number().min(0.5).max(14).nullable().default(null),
  email: z.email().max(200),
  consent: z.literal(true),
  consentVersion: z.string().max(20),
  photoRefs: z.array(ref).min(1).max(4),
  look: z.enum(["real", "toon"]).default("real"),
  avatarRef: ref,
  // Positional: entry i is story scene i, "" when its preview picture failed (production paints it).
  sceneRefs: z.array(z.union([ref, z.literal("")])).min(1).max(8),
  // Task 12: the name and dedication the family heard and confirmed (the recording proves what they heard).
  nameCheck: z.object({ saying: z.string().max(200), dedication: z.string().max(400), recordingRef: ref }),
});

type SessionParams = Stripe.Checkout.SessionCreateParams;

/** The exact parameters of one Checkout Session. Built once per attempt and stored, so a retry repeats them. */
function sessionParams(order: Order, base: string): SessionParams {
  const story = getStory(order.story);
  return {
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
            name: `${story?.title ?? "Your story"}: personalized movie`,
            description: `${MOVIE.length}, ${MOVIE.scenes.toLowerCase()}, narrated, with music. ${MOVIE.format}. Delivered within ${MOVIE.deliveryHours} hours. Order ${orderNumber(order.id)}.`,
          },
        },
      },
    ],
    metadata: { order_id: order.id, offer: order.offer, brand: BRAND },
    payment_intent_data: { metadata: { order_id: order.id } },
    // No expires_at: a time-based parameter would differ on a retry and break the idempotency key. Stripe's default
    // lifetime (24 h) applies, and an old session is expired explicitly before a new one is made.
    success_url: `${base}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/create/${order.story}?cancelled=1`,
  };
}

type Reply = { orderId: string; status: string; url: string };
const statusPage = (o: Order, status: string = o.status): Reply => ({ orderId: o.id, status, url: `/success?order=${o.id}` });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const statusCode = (e: unknown) => (e as { statusCode?: number }).statusCode ?? 0;

/** Closes a session at Stripe so it can never take money. Returns its final status ("complete" if it was paid first). */
async function closeSession(id: string): Promise<Stripe.Checkout.Session.Status | null> {
  const s = await stripe()
    .checkout.sessions.expire(id)
    .catch(async () => stripe().checkout.sessions.retrieve(id));
  return s.status;
}

/**
 * The open Checkout Session for an unpaid order: the stored one while Stripe still accepts it, otherwise a new one.
 * - An old session is expired at Stripe before a replacement exists, so two sessions can never both take money.
 *   If Stripe says the old one completed, the payment is on its way: we show the status page instead.
 *   A session whose bank payment already failed is finished: a new one is opened so the family can pay again.
 * - The next attempt's number and parameters are stored first; every request for that attempt (a retry after a lost
 *   response, a second tab) sends the same idempotency key with the same parameters, so Stripe returns one session.
 */
async function openSession(order: Order, base: string): Promise<Reply> {
  for (let round = 0; round < 4; round++) {
    const now = Date.now();
    const cur = (await getOrder(order.id)) ?? order;
    if (PAID.has(cur.status) || cur.status === "payment_pending") return statusPage(cur);
    const failed = (id: string) => cur.stripe.failedSessions.includes(id);
    if (cur.stripe.sessionUrl && cur.stripe.expiresAt * 1000 > now && !failed(cur.stripe.sessionId)) {
      return { orderId: cur.id, status: cur.status, url: cur.stripe.sessionUrl };
    }

    if (cur.stripe.sessionId) {
      const old = await stripe().checkout.sessions.retrieve(cur.stripe.sessionId);
      const final = old.status === "open" ? await closeSession(old.id) : old.status;
      if (final === "complete" && !failed(old.id)) return statusPage(cur, "confirming");
      await updateOrder(cur.id, (o) => (o.stripe.sessionId === old.id ? { ...o, stripe: { ...o.stripe, sessionId: "", sessionUrl: "", expiresAt: 0 } } : null));
    }

    if (cur.erasedAt) throw new Error(`order ${cur.id} was erased`);
    // Claim the next attempt (or join the one another request already claimed).
    const claimed = await updateOrder(cur.id, (o) =>
      o.erasedAt || o.stripe.pending || o.stripe.sessionId
        ? null
        : { ...o, stripe: { ...o.stripe, pending: { attempt: o.stripe.attempt + 1, params: JSON.stringify(sessionParams(o, base)) } } },
    );
    const pending = claimed?.order.stripe.pending;
    if (!pending) continue; // someone stored a session meanwhile: start over and reuse it

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe().checkout.sessions.create(JSON.parse(pending.params) as SessionParams, {
        idempotencyKey: `checkout:${cur.id}:${pending.attempt}`,
      });
    } catch (e) {
      const code = statusCode(e);
      // 409: Stripe is still running another request with this key (a second tab); 429: too many requests.
      // Stripe asks for a retry with the same key, so the attempt stays and we try again shortly.
      if (code === 409 || code === 429) {
        await wait(400 * (round + 1));
        continue;
      }
      // Any other 4xx is Stripe's final answer for this key, so repeating it can't help: retire the attempt.
      // (Network errors and 5xx keep the attempt, so the retry repeats it and can't create a second session.)
      if (code >= 400 && code < 500) {
        await updateOrder(cur.id, (o) =>
          o.stripe.pending?.attempt === pending.attempt ? { ...o, stripe: { ...o.stripe, attempt: pending.attempt, pending: null } } : null,
        );
      }
      throw e;
    }
    const usable = session.status === "open" && session.expires_at * 1000 > Date.now() && !!session.url;
    const saved = await updateOrder(cur.id, (o) =>
      o.stripe.pending?.attempt !== pending.attempt
        ? null
        : {
            ...o,
            stripe: {
              ...o.stripe,
              attempt: pending.attempt,
              pending: null,
              ...(usable ? { sessionId: session.id, sessionUrl: session.url ?? "", expiresAt: session.expires_at } : {}),
            },
          },
    );
    if (usable) {
      // Recorded by us, or by a parallel request that got the same session from Stripe: hand it out.
      if (saved?.changed || saved?.order.stripe.sessionId === session.id) return { orderId: cur.id, status: saved?.order.status ?? cur.status, url: session.url ?? "" };
      // Otherwise the order moved on without it: never hand out a session the order doesn't know about.
      if ((await closeSession(session.id)) === "complete") return statusPage(cur, "confirming");
      continue;
    }
    if (session.status === "complete" && !failed(session.id)) return statusPage(cur, "confirming");
    // The key belonged to a session that has since expired or failed (a very late retry): the next round makes a new attempt.
  }
  throw new Error(`order ${order.id}: could not open a checkout session`);
}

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
  if (o.sceneRefs.length !== story.scenes.length || !o.sceneRefs.some(Boolean)) {
    return Response.json({ error: "Some order details are missing." }, { status: 400 });
  }

  const saying = cleanSaying(o.nameCheck.saying);
  const dedication = cleanDedication(o.nameCheck.dedication);
  if (saying === null || !dedication) return Response.json({ error: "Please listen to the name again.", code: "name_check" }, { status: 400 });

  const deleted = () => Response.json({ error: "This preview was deleted. Please start a new one.", code: "deleted" }, { status: 410 });
  try {
    if (await previewDeleted(o.draftId)) return deleted(); // its files are gone: nothing to make a movie from
    // Only the recording this server made for this preview, name, spelling and dedication: that is what the movie
    // ends with, so the order must say exactly what the family heard.
    const heard = await recordingSays(o.nameCheck.recordingRef, { draft: o.draftId, name: o.childName, saying, dedication });
    if (!heard) return Response.json({ error: "Please listen to the name again.", code: "name_check" }, { status: 400 });
    const at = new Date().toISOString();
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
        nameCheck: {
          saying,
          dedication,
          recordingRef: o.nameCheck.recordingRef,
          voice: heard.voice,
          lang: heard.lang,
          heardAt: new Date(heard.at).toISOString(),
          confirmedAt: at,
        },
      },
      CONSENT_VERSION,
    );
    // Deleted while this click was on its way (after the check above): the order must not be paid for.
    if (await dropOrderOfDeletedPreview(order)) return deleted();
    const reply = await openSession(order, siteUrl(request));
    await trackStage("checkout", o.draftId, liveMode() ? "live" : "test"); // anonymous: a keyed hash of the draft id
    return Response.json(reply);
  } catch (e) {
    console.error("checkout failed", e);
    return Response.json({ error: "Checkout is unavailable right now. Please try again." }, { status: 502 });
  }
}
