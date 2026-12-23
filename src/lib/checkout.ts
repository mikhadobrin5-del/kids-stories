import "server-only";
import type Stripe from "stripe";
import { z } from "zod";
import { CONSENT_VERSION } from "@/lib/consent";
import { recordingSays } from "@/lib/name-recording";
import { NAME_HINT, cleanName } from "@/lib/names";
import { BRAND, MOVIE, type OfferKey, onSale } from "@/lib/offers";
import { DRAFT_ID, type Order, type OrderContent, PAID, getOrder, orderNumber, updateOrder } from "@/lib/orders";
import { previewDeleted } from "@/lib/privacy";
import { cleanDedication, cleanSaying } from "@/lib/voice-check";
import { isRef } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { stripe } from "@/lib/stripe";

// The Stripe Checkout Session of an order (moved from the checkout route so gift purchases use the same, task 15).

const ref = z.string().refine(isRef, "invalid asset");

export const OrderInput = z.object({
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
export function sessionParams(order: Order, base: string): SessionParams {
  const story = getStory(order.story);
  const gift = order.offer === "gift";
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
            name: gift ? "Gift: a personalized animated movie" : `${story?.title ?? "Your story"}: personalized movie`,
            description: gift
              ? `A code for one personalized movie (any story), with a printable card. Valid 12 months. Order ${orderNumber(order.id)}.`
              : `${MOVIE.length}, ${MOVIE.scenes.toLowerCase()}, narrated, with music. ${MOVIE.format}. Delivered within ${MOVIE.deliveryHours} hours. Order ${orderNumber(order.id)}.`,
          },
        },
      },
    ],
    metadata: { order_id: order.id, offer: order.offer, brand: BRAND },
    payment_intent_data: { metadata: { order_id: order.id } },
    // No expires_at: a time-based parameter would differ on a retry and break the idempotency key. Stripe's default
    // lifetime (24 h) applies, and an old session is expired explicitly before a new one is made.
    success_url: `${base}/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: gift ? `${base}/gift?cancelled=1` : `${base}/create/${order.story}?cancelled=1`,
  };
}

export type ReadOrder = { ok: true; draftId: string; content: OrderContent } | { ok: false; response: Response };
const no = (error: string, status = 400, code?: string): ReadOrder => ({ ok: false, response: Response.json(code ? { error, code } : { error }, { status }) });

/**
 * Checks what a preview's order step sends (checkout, or a pack or gift code: tasks 14–15) and turns it into the
 * order's content: the story's scenes, the photo permission of this very version, and the name and dedication the
 * family heard (the recording proves what they heard). `offer` replaces the one sent (a code always buys one movie).
 */
export async function readOrderInput(body: unknown, offer?: OfferKey): Promise<ReadOrder> {
  const parsed = OrderInput.safeParse(body);
  if (!parsed.success) return no("Some order details are missing.");
  const o = parsed.data;
  const what = offer ?? o.offer;
  if (!offer && !onSale(what)) return no("That option isn't available right now.");
  if (o.consentVersion !== CONSENT_VERSION) return no("Please confirm the photo permission again.", 400, "consent");
  const story = getStory(o.story);
  if (!story) return no("Unknown story.");
  if (o.sceneRefs.length !== story.scenes.length || !o.sceneRefs.some(Boolean)) return no("Some order details are missing.");
  const saying = cleanSaying(o.nameCheck.saying);
  const dedication = cleanDedication(o.nameCheck.dedication);
  if (saying === null || !dedication) return no("Please listen to the name again.", 400, "name_check");
  // Its files are gone: nothing to make a movie from.
  if (await previewDeleted(o.draftId)) return no("This preview was deleted. Please start a new one.", 410, "deleted");
  // Only the recording this server made for this preview, name, spelling and dedication: that is what the movie
  // ends with, so the order must say exactly what the family heard.
  const heard = await recordingSays(o.nameCheck.recordingRef, { draft: o.draftId, name: o.childName, saying, dedication });
  if (!heard) return no("Please listen to the name again.", 400, "name_check");
  return {
    ok: true,
    draftId: o.draftId,
    content: {
      story: story.slug,
      offer: what,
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
        confirmedAt: new Date().toISOString(),
      },
    },
  };
}

export type Reply = { orderId: string; status: string; url: string };
export const statusPage = (o: Order, status: string = o.status): Reply => ({ orderId: o.id, status, url: `/success?order=${o.id}` });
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
export async function openSession(order: Order, base: string): Promise<Reply> {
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

