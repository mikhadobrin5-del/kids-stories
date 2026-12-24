import { after } from "next/server";
import { readOrderInput } from "@/lib/checkout";
import { CONSENT_VERSION } from "@/lib/consent";
import { cleanCode, codeRef, creditFor, giveBackCredit, spendCredit } from "@/lib/credits";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { indexOrderEmail } from "@/lib/lookup";
import { PAID, dueFrom, indexPaidOrder, orderForDraft, outboxItem, transition } from "@/lib/orders";
import { closeCheckout, dropOrderOfDeletedPreview, secureOrderFiles } from "@/lib/privacy";
import { CLOSED_NOTE, liveMode, sales } from "@/lib/sales";

const REFUSED: Record<string, string> = {
  unknown: "We don't know this code. Please check it, letter by letter.",
  expired: "This code has expired.",
  used_up: "Every movie on this code has been used.",
  revoked: "This code no longer works. If you were given a new one, please use that.",
};

// Tasks 14–15: a pack or gift code pays for this preview's movie instead of a card. The order step sends what it
// sends to checkout, plus the code; the movie is then ordered at once, like a card payment, with no email back and
// forth. Each use is one movie for one child, with that child's photo permission given on this very order step.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  const state = sales();
  if (!state.open) return Response.json({ error: `${CLOSED_NOTE} Your preview is saved on this device.`, code: "payments_off" }, { status: 503 });
  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = cleanCode(body?.code);
  if (!code) return Response.json({ error: REFUSED.unknown, code: "code" }, { status: 400 });
  try {
    const input = await readOrderInput(body, "single");
    if (!input.ok) return input.response;
    const order = await orderForDraft(input.draftId, input.content, CONSENT_VERSION);
    if (await dropOrderOfDeletedPreview(order)) return Response.json({ error: "This preview was deleted. Please start a new one.", code: "deleted" }, { status: 410 });
    const done = { orderId: order.id, url: `/success?order=${order.id}` };
    if (PAID.has(order.status) || order.status === "payment_pending") {
      // A repeat of this very request is answered as before; a movie paid by card isn't paid twice.
      if (order.paidWith !== codeRef(code)) return Response.json({ error: "This movie is already paid for.", code: "paid" }, { status: 409 });
      await finish(order.id, order.email); // a first try may have stopped after "paid": finish what it started
      return Response.json(done);
    }
    // A card payment page this order may have open is closed first, so the movie can't also be paid by card.
    if (await closeCheckout(order)) return Response.json({ error: "A card payment for this movie is on its way. Please wait for its email.", code: "paying" }, { status: 409 });
    // A code bought in the Stripe sandbox never pays for a real movie (and the other way round).
    const credit = await creditFor(code);
    if (credit && credit.livemode !== liveMode()) return Response.json({ error: REFUSED.unknown, code: "unknown" }, { status: 400 });
    const used = await spendCredit(code, order.id);
    if (used !== "ok") return Response.json({ error: REFUSED[used], code: used }, { status: 400 });
    const at = new Date();
    const r = await transition(order.id, ["checkout", "payment_failed"], "paid", `paid with a code (${codeRef(code)})`, (o) => ({
      amountCents: 0,
      paidWith: codeRef(code),
      // A card payment arriving after all (a page closed too late) is flagged as a duplicate, to be refunded.
      stripe: { ...o.stripe, paidSession: `code:${o.id}` },
      paidAt: at.toISOString(),
      dueAt: dueFrom(at),
      outbox: [...o.outbox, outboxItem("studio-new-order"), outboxItem("customer-paid")],
    }));
    if (!r.moved) {
      // The same request sent twice at once: the other one ordered this movie with this very code, and its use of
      // the code is the one both asked for. Giving it back would make the paid movie free.
      if (r.order && PAID.has(r.order.status) && r.order.paidWith === codeRef(code)) {
        await finish(order.id, order.email);
        return Response.json(done);
      }
      await giveBackCredit(code, order.id);
      return Response.json({ error: "This movie can't be ordered right now. Please reload the page.", code: "state" }, { status: 409 });
    }
    await finish(order.id, order.email);
    return Response.json(done);
  } catch (e) {
    console.error("code redeem failed", e);
    return Response.json({ error: "We couldn't use the code right now. Please try again." }, { status: 502 });
  }
}

/**
 * After the "paid" change: list the order for the desk and the cron, index its email, copy its files and send its
 * emails. Every step is idempotent, so a repeat of the request (after an error here) finishes the job.
 */
async function finish(orderId: string, email: string): Promise<void> {
  await indexPaidOrder(orderId);
  await indexOrderEmail(orderId, email).catch((e) => console.error(`order ${orderId}: email index`, e));
  after(async () => {
    await secureOrderFiles(orderId).catch((e) => console.error(`order ${orderId}: securing files failed`, e));
    await flushOutbox(orderId);
  });
}
