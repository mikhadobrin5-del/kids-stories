import { after } from "next/server";
import { falProvider, hookValid } from "@/lib/fal-provider";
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
  after(() => advance(order, falProvider(order)).then(() => undefined).catch((e) => console.error("production hook", order, e)));
  return Response.json({ ok: true });
}
