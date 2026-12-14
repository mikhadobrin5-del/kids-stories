import { after } from "next/server";
import { flagIfLate } from "@/lib/delivery";
import { falProvider, hookValid } from "@/lib/fal-provider";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { ORDER_ID } from "@/lib/orders";
import { advance } from "@/lib/production";

export const maxDuration = 60;

// fal calls this when a production job finishes. It is only a nudge: the body is not trusted, and the worker
// reads every result from fal itself. The URL carries a signature per order, so nobody else can trigger work.
export async function POST(request: Request) {
  const refused = guard(request, "worker"); // the worker spends money: same-origin and rate limit first (AGENTS.md)
  if (refused) return refused;
  const url = new URL(request.url);
  const order = url.searchParams.get("order") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!ORDER_ID.test(order) || !hookValid(order, sig)) return new Response("Not found", { status: 404 });
  after(async () => {
    await advance(order, falProvider(order)).catch((e) => console.error("production hook", order, e));
    // Production runs past the deadline: tell the family now rather than at the next daily check.
    if (await flagIfLate(order).catch(() => false)) await flushOutbox(order);
  });
  return Response.json({ ok: true });
}
