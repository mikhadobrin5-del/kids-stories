import { timingSafeEqual } from "node:crypto";
import { falProvider } from "@/lib/fal-provider";
import { flagIfLate } from "@/lib/delivery";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { PAID, getOrder, listOrderIds } from "@/lib/orders";
import { finishPendingErasures, finishPreviewErasures, secureOrderFiles } from "@/lib/privacy";
import { ACTIVE, advance } from "@/lib/production";

export const maxDuration = 300;
const PAGE = 200;
/** Leaves time to answer before Vercel stops the function. */
const BUDGET_MS = 240_000;

// Daily safety net (vercel.json): moves every order in production forward and retries owed emails, in case a
// webhook or a page visit that would have done it never came. Vercel sends "Authorization: Bearer $CRON_SECRET".
// It walks every paid order (only paid orders have work or emails), page by page, not just the newest ones.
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
  const refused = guard(request, "worker"); // the worker spends money: rate limit as for every paid entry point
  if (refused) return refused;
  const started = Date.now();
  let orders = 0;
  let advanced = 0;
  let emails = 0;
  let complete = true;
  for (let offset = 0; ; offset += PAGE) {
    const { ids } = await listOrderIds("paid", offset, PAGE);
    for (const id of ids) {
      if (Date.now() - started > BUDGET_MS) {
        complete = false;
        break;
      }
      orders++;
      const o = await getOrder(id);
      if (!o) continue;
      try {
        // Files a paid order still has only in the preview folders (a copy that failed after payment).
        if (PAID.has(o.status) && !o.filesSecuredAt && !o.erasedAt) await secureOrderFiles(id);
        if (ACTIVE.has(o.status)) {
          await advance(id, falProvider(id));
          advanced++;
        }
        // Past the promised deadline: one apology with a refund offer to the family, one alert to the team.
        const late = await flagIfLate(id);
        if (late || o.outbox.some((x) => x.status === "pending" || x.status === "sending")) emails += await flushOutbox(id);
      } catch (e) {
        console.error("cron: order", id, e);
      }
    }
    if (!complete || ids.length < PAGE) break;
  }
  if (!complete) console.error(`cron: stopped after ${orders} orders (time budget); the rest wait for the next run`);
  // Erases whose file deletion failed (paid or not): finish them.
  const erasures = await finishPendingErasures().catch((e) => {
    console.error("cron: erasures", e);
    return 0;
  });
  // Preview deletions ("Delete my photos") that storage refused.
  const previewErasures = await finishPreviewErasures().catch((e) => {
    console.error("cron: preview erasures", e);
    return 0;
  });
  return Response.json({ orders, advanced, emails, erasures, previewErasures, complete });
}
