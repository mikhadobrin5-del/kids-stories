import { z } from "zod";
import { runAfterResponse } from "@/lib/background";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { requestOrderLinks } from "@/lib/lookup";

// "Find my order" (task 09). The answer is the same whether or not the address has an order: the order's status page
// goes by email to the address the order was placed with, never to the page.
const Body = z.object({ email: z.string().trim().max(254).pipe(z.email()) });

export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Please enter the email address you ordered with." }, { status: 400 });
  const queued = await requestOrderLinks(parsed.data.email);
  for (const id of queued) runAfterResponse(() => flushOutbox(id), `order ${id}: lookup email`);
  return Response.json({ ok: true });
}
