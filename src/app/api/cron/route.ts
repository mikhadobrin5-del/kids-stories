import { timingSafeEqual } from "node:crypto";
import { creditsToRemind, markReminded } from "@/lib/credits";
import { falProvider } from "@/lib/fal-provider";
import { flagIfLate } from "@/lib/delivery";
import { flushOutbox } from "@/lib/fulfil";
import { guard } from "@/lib/guard";
import { kv } from "@/lib/kv";
import { PAID, getOrder, listOrderIds, updateOrder, withEmail } from "@/lib/orders";
import { finishPendingErasures, finishPreviewErasures, secureOrderFiles } from "@/lib/privacy";
import { ACTIVE, advance } from "@/lib/production";

export const maxDuration = 300;
const PAGE = 200;
/** Leaves time to answer before Vercel stops the function. */
const BUDGET_MS = 240_000;
/**
 * Where a run that hit the time budget stopped in the paid list: the next run starts there and goes round, so
 * every order is reached in turn however long the list gets (Codex review, task 11 round 2). New orders join at
 * the front of the list, so a saved position can only repeat a few orders, never skip one.
 */
const CRON_CURSOR = "cron:paid-cursor";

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

/**
 * Queues and sends the reminder of every code due one. It is queued before the code is marked reminded (the outbox
 * keeps one per order, so a repeat sends nothing more), and one order's failure doesn't hold up the others: what
 * fails here is picked up by the next run.
 */
async function remindCredits(): Promise<number> {
  let n = 0;
  for (const { id, source } of await creditsToRemind()) {
    try {
      const r = await updateOrder(source, (o) => (o.erasedAt ? null : { ...o, outbox: withEmail(o, "customer-credit-reminder") }));
      await markReminded(id);
      if (r?.changed) n += await flushOutbox(source);
    } catch (e) {
      console.error(`order ${source}: code reminder`, e);
    }
  }
  return n;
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
  const start = Math.max(0, Math.floor(Number(await kv().get(CRON_CURSOR).catch(() => null)) || 0));
  let stopAt = 0; // where the next run starts
  let pos = start;
  let wrapped = start === 0; // from the top, there is nothing to come back for
  scan: for (;;) {
    const { ids } = await listOrderIds("paid", pos, PAGE);
    for (const [k, id] of ids.entries()) {
      if (wrapped && start > 0 && pos + k >= start) break scan; // back where this run began: every order seen
      if (Date.now() - started > BUDGET_MS) {
        complete = false;
        stopAt = pos + k;
        break scan;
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
    pos += ids.length;
    if (ids.length < PAGE) {
      if (wrapped) break; // the end of the list, after coming round (or starting at the top)
      wrapped = true; // the end of the list: go round to the newest orders, up to where this run began
      pos = 0;
    }
  }
  await kv()
    .set(CRON_CURSOR, String(stopAt))
    .catch((e) => console.error("cron: cursor", e)); // without it the next run starts from the top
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
  // Tasks 14–15: a month before a pack or gift code with movies left runs out, its buyer gets one reminder.
  const reminders = await remindCredits().catch((e) => {
    console.error("cron: code reminders", e);
    return 0;
  });
  return Response.json({ orders, advanced, emails, erasures, previewErasures, reminders, complete });
}
