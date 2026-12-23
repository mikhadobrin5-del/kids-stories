import { dropCard, linkGift, newCode, newToken, orderForManage, replaceCode } from "@/lib/credits";
import { guard } from "@/lib/guard";
import { PAID, getOrder, updateOrder } from "@/lib/orders";

// Task 15: the buyer lost the card (or sent the link to the wrong person). With their private key, the old code and
// QR link stop working at once and a new code and card replace them, with the same movie still on it.
export async function POST(request: Request) {
  const refused = guard(request, "checkout");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { k?: unknown } | null;
  const key = typeof body?.k === "string" ? body.k : "";
  const id = await orderForManage(key);
  const o = id ? await getOrder(id) : null;
  if (!o?.credit?.card || !o.gift || o.erasedAt || !PAID.has(o.status)) return Response.json({ error: "This gift card is no longer active." }, { status: 404 });
  const code = newCode("gift");
  const card = newToken();
  // The new code carries what was left; if the old one was already replaced (a second click), nothing changes.
  const moved = await replaceCode(o.credit.code, code);
  if (!moved) return Response.json({ error: "This card was already replaced or used up. Please reload the page." }, { status: 409 });
  const r = await updateOrder(o.id, (cur) => ({
    ...cur,
    credit: { code, card, manage: key },
    history: [...cur.history, { at: new Date().toISOString(), status: cur.status, note: "gift card replaced by the buyer: old code and link stopped" }],
  }));
  if (!r) return Response.json({ error: "Please try again." }, { status: 502 });
  await linkGift(o.id, card, key);
  await dropCard(o.credit.card);
  return Response.json({ ok: true });
}
