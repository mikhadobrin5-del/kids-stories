import { dropCard, linkGift, newCode, newToken, orderForManage, replaceCode, revokeCredit } from "@/lib/credits";
import { guard } from "@/lib/guard";
import { PAID, getOrder, updateOrder } from "@/lib/orders";

const gone = () => Response.json({ error: "This gift card is no longer active." }, { status: 404 });

// Task 15: the buyer lost the card (or sent the link to the wrong person). With their private key, the old code and
// QR link stop working at once and a new code and card replace them, with the same movie still on it. The new code
// is written on the order before the old one is revoked, so a retry after a storage failure finishes the same swap.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { k?: unknown } | null;
  const key = typeof body?.k === "string" ? body.k : "";
  const id = await orderForManage(key);
  const o = id ? await getOrder(id) : null;
  if (!o?.credit?.card || !o.gift || o.erasedAt || !PAID.has(o.status)) return gone();
  try {
    return await swap(o.id, { code: o.credit.code, card: o.credit.card }, key);
  } catch (e) {
    console.error(`order ${o.id}: gift card replacement`, e);
    return Response.json({ error: "Please try again." }, { status: 502 }); // a retry finishes the same swap
  }
}

async function swap(orderId: string, old: { code: string; card: string }, key: string): Promise<Response> {
  // 1. The replacement, chosen once: a retry reuses the one already written.
  const planned = await updateOrder(orderId, (cur) =>
    cur.credit && !cur.credit.next ? { ...cur, credit: { ...cur.credit, next: { code: newCode("gift"), card: newToken() } } } : null,
  );
  const next = (planned?.order ?? (await getOrder(orderId)))?.credit?.next;
  if (!next) return Response.json({ error: "Please try again." }, { status: 502 });
  // 2. The old code stops; the new one carries what was left.
  const moved = await replaceCode(old.code, next.code);
  if (!moved) return Response.json({ error: "This card can't be replaced. Please reload the page." }, { status: 409 });
  // 3. The order points at the new code, unless the gift was refunded meanwhile (then the new code stops too).
  let refunded = false;
  const r = await updateOrder(orderId, (cur) => {
    if (cur.credit?.next?.code !== next.code) return null;
    if (!PAID.has(cur.status) || cur.erasedAt) return ((refunded = true), null);
    return {
      ...cur,
      credit: { code: next.code, card: next.card, manage: key, next: null },
      history: [...cur.history, { at: new Date().toISOString(), status: cur.status, note: "gift card replaced by the buyer: old code and link stopped" }],
    };
  });
  if (refunded) {
    await revokeCredit(next.code);
    return gone();
  }
  if (!r) return Response.json({ error: "Please try again." }, { status: 502 });
  await linkGift(orderId, next.card, key);
  await dropCard(old.card);
  return Response.json({ ok: true });
}
