import { timingSafeEqual } from "node:crypto";
import { falProvider } from "@/lib/fal-provider";
import { flushOutbox } from "@/lib/fulfil";
import { getOrder, listOrderIds } from "@/lib/orders";
import { ACTIVE, advance } from "@/lib/production";

export const maxDuration = 300;

// Daily safety net (vercel.json): moves every order in production forward and retries owed emails, in case a
// webhook or a page visit that would have done it never came. Vercel sends "Authorization: Bearer $CRON_SECRET".
function authorized(request: Request): boolean {
  // The header is read first on purpose: touching the request keeps this handler from being prerendered at build
  // time (with Cache Components a GET handler that reads nothing from the request would be frozen as a static 404).
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Not found", { status: 404 });
  const ids = await listOrderIds(500);
  let advanced = 0;
  let emails = 0;
  for (const id of ids) {
    const o = await getOrder(id);
    if (!o) continue;
    try {
      if (ACTIVE.has(o.status)) {
        await advance(id, falProvider(id));
        advanced++;
      }
      if (o.outbox.some((x) => x.status === "pending" || x.status === "sending")) emails += await flushOutbox(id);
    } catch (e) {
      console.error("cron: order", id, e);
    }
  }
  return Response.json({ orders: ids.length, advanced, emails });
}
