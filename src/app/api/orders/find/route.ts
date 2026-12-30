import { z } from "zod";
import { runAfterResponse } from "@/lib/background";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { requestFamilyLink, requestOrderLinks } from "@/lib/lookup";
import { FAMILY_ENABLED } from "@/lib/offers";

// "Find my order" (task 09). The answer is the same whether or not the address has an order: the order's status page
// goes by email to the address the order was placed with, never to the page. With "My movies" on, that email is one
// sign-in link to the page with all of the family's orders.
const Body = z.object({ email: z.string().trim().max(254).pipe(z.email()) });

export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Please enter the email address you ordered with." }, { status: 400 });
  const family = FAMILY_ENABLED ? await requestFamilyLink(parsed.data.email) : null;
  const queued = FAMILY_ENABLED ? (family ? [family] : []) : await requestOrderLinks(parsed.data.email);
  for (const id of queued) runAfterResponse(() => flushOutbox(id), `order ${id}: lookup email`);
  return Response.json({ ok: true });
}
