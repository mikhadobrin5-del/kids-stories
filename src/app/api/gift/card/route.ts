import { creditFor, orderForCard, orderForManage, remaining } from "@/lib/credits";
import { PAID, getOrder } from "@/lib/orders";

// Task 15: a gift card. `t` is the card's QR link (the person receiving the gift: it shows the code), `k` is the
// buyer's private key from their email (also gives the card's link, to print or send). Both stop with a refund, an
// erase, or a replaced card.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const key = params.get("k") ?? "";
  const id = key ? await orderForManage(key) : await orderForCard(params.get("t") ?? "");
  const o = id ? await getOrder(id) : null;
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  const gone = () => Response.json({ error: "This gift card is no longer active." }, { status: 404, headers });
  if (!o?.credit || !o.gift || o.erasedAt || !PAID.has(o.status)) return gone();
  if (!key && o.credit.card !== params.get("t")) return gone(); // an old card, replaced since
  const c = await creditFor(o.credit.code);
  if (!c || c.revokedAt) return gone();
  return Response.json(
    {
      from: o.gift.from,
      to: o.gift.to,
      message: o.gift.message,
      code: o.credit.code,
      left: remaining(c),
      expiresAt: c.expiresAt,
      ...(key ? { card: o.credit.card } : {}),
    },
    { headers },
  );
}
