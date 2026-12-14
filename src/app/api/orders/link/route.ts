import { runAfterResponse } from "@/lib/background";
import { LINK_RESENDS_PER_DAY, resendLink } from "@/lib/delivery";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { ORDER_ID } from "@/lib/orders";

// "Email me my link again" on the order status page (task 07). The order id in the page's address is the family's
// proof; the link only ever goes to the email address of the order, never to one given here.
export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { order?: unknown } | null;
  const id = typeof body?.order === "string" && ORDER_ID.test(body.order) ? body.order : "";
  if (!id) return Response.json({ error: "Unknown order." }, { status: 400 });
  const verdict = await resendLink(id);
  if (verdict === "limit") return Response.json({ error: `We've sent it ${LINK_RESENDS_PER_DAY} times today. Check your spam folder, or reply to any of our emails.` }, { status: 429 });
  if (verdict === "not_delivered") return Response.json({ error: "Your movie isn't delivered yet: the link comes by email as soon as it is." }, { status: 409 });
  runAfterResponse(() => flushOutbox(id), `order ${id}: link email`);
  return Response.json({ ok: true });
}
