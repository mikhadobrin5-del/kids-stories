import { after } from "next/server";
import { deliverMovie, isLate } from "@/lib/delivery";
import { falProvider } from "@/lib/fal-provider";
import { flushOutbox } from "@/lib/fulfil";
import { FIX_REASONS, type FixReason } from "@/lib/analytics";
import { guard } from "@/lib/guard";
import { type Order, ORDER_ID, type OrderView, getOrder, itemKey, listOrderIds, orderNumber } from "@/lib/orders";
import { deliveryLink, eraseOrder, revokeDeliveryLink, secureOrderFiles } from "@/lib/privacy";
import { advance, approve, capCents, changeSaying, redo, resume, startProduction } from "@/lib/production";
import { refundOrder } from "@/lib/refunds";
import { toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { isStudioAdmin } from "@/lib/studio";

export const maxDuration = 60;
const PAGE = 100;

// The team's order desk (/studio/orders): the list of orders, one order with all its files, and the
// production actions. Only with the studio key (and never when STUDIO_KEY is missing): it shows children's
// photos and parents' emails.

const denied = () => Response.json({ error: "Studio key required." }, { status: 401 });
const signed = (ref: string) => (ref ? toUrl(ref, 6 * 3600).catch(() => "") : Promise.resolve(""));

function summary(o: Order) {
  return {
    id: o.id,
    number: orderNumber(o.id),
    status: o.status,
    story: getStory(o.story)?.title ?? o.story,
    child: o.childName,
    createdAt: o.createdAt,
    paidAt: o.paidAt,
    dueAt: o.dueAt,
    costCents: o.production?.costCents ?? 0,
    waiting: o.production
      ? [...o.production.shots.flatMap((s) => [...(s.paint ? [s.paint] : []), s.clip, s.line]), o.production.master].filter((s) => s.status === "manual").length
      : 0,
  };
}

async function detail(o: Order) {
  const p = o.production;
  return {
    ...summary(o),
    email: o.email,
    age: o.age,
    relationship: o.relationship,
    look: o.look,
    consent: o.consent,
    amountCents: o.amountCents,
    erasedAt: o.erasedAt ?? null,
    deliveredAt: o.deliveredAt ?? null,
    late: isLate(o),
    refundRequest: o.refundRequest ? { status: o.refundRequest.status, at: o.refundRequest.at, error: o.refundRequest.error, attempt: o.refundRequest.attempt } : null,
    refunds: o.refunds ?? [],
    disputes: o.disputes ?? [],
    erasePending: !!o.erasedAt && !o.erasedFilesAt,
    delivery: o.delivery ? { url: o.delivery.revokedAt ? "" : `/watch?t=${o.delivery.token}`, createdAt: o.delivery.createdAt, revokedAt: o.delivery.revokedAt } : null,
    history: o.history,
    duplicates: o.stripe.duplicates,
    outbox: o.outbox.map((m) => ({ kind: itemKey(m), status: m.status, attempts: m.attempts, lastError: m.lastError, sentAt: m.sentAt })),
    photos: await Promise.all(o.photoRefs.map(signed)),
    portrait: await signed(o.avatarRef),
    scenes: await Promise.all(o.sceneRefs.map(signed)),
    // Task 12: what the family heard and confirmed before paying, and what the team fixed since.
    nameCheck: o.nameCheck
      ? {
          saying: o.nameCheck.saying,
          dedication: o.nameCheck.dedication,
          voice: o.nameCheck.voice,
          lang: o.nameCheck.lang,
          heardAt: o.nameCheck.heardAt,
          confirmedAt: o.nameCheck.confirmedAt,
          changedByTeam: o.nameCheck.changedByTeam ?? 0,
          recording: await signed(o.nameCheck.recordingRef),
        }
      : null,
    fixes: o.fixes ?? [],
    capCents: capCents(),
    production: p
      ? {
          lang: p.lang,
          voice: p.voice,
          costCents: p.costCents,
          qc: p.qc,
          runs: p.runs.slice(-60),
          master: { ...p.master, url: await signed(p.master.ref) },
          approvedVersion: p.approved?.version ?? null,
          shots: await Promise.all(
            p.shots.map(async (s) => ({
              key: s.key,
              text: s.text,
              spoken: s.spoken ?? null,
              outro: !!s.outro,
              seconds: (s.ms ?? 10_000) / 1000,
              still: await signed(s.still),
              paint: s.paint ? { ...s.paint, url: "" } : null,
              clip: { ...s.clip, url: await signed(s.clip.ref) },
              line: { ...s.line, url: await signed(s.line.ref) },
            })),
          ),
        }
      : null,
  };
}

export async function GET(request: Request) {
  if (!isStudioAdmin(request)) return denied();
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  if (id) {
    const o = ORDER_ID.test(id) ? await getOrder(id) : null;
    return o ? Response.json(await detail(o)) : Response.json({ error: "No such order." }, { status: 404 });
  }
  // Paid orders by default (every one, page by page); "all" also shows checkouts that were never paid.
  const view: OrderView = params.get("view") === "all" ? "all" : "paid";
  const offset = Math.max(0, Math.floor(Number(params.get("offset")) || 0));
  const { ids, total } = await listOrderIds(view, offset, PAGE);
  const orders = (await Promise.all(ids.map((x) => getOrder(x)))).filter((o): o is Order => o !== null);
  return Response.json({ orders: orders.map(summary), total, next: offset + ids.length < total ? offset + ids.length : null });
}

type Action = { action?: unknown; id?: unknown; shot?: unknown; what?: unknown; lang?: unknown; voice?: unknown; note?: unknown; reason?: unknown; saying?: unknown };

export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  if (!isStudioAdmin(request)) return denied();
  const b = (await request.json().catch(() => null)) as Action | null;
  const id = typeof b?.id === "string" && ORDER_ID.test(b.id) ? b.id : "";
  if (!id) return Response.json({ error: "Bad order id." }, { status: 400 });
  const kick = () => after(() => advance(id, falProvider(id)).then(() => undefined));

  switch (b?.action) {
    case "start": {
      // First the order's own copies of its photos and scenes (private storage), then the jobs.
      const secured = await secureOrderFiles(id).then(() => "", (e: Error) => e.message);
      if (secured) return Response.json({ error: `Could not copy the order's files: ${secured}` }, { status: 502 });
      const r = await startProduction(id, { lang: b.lang === "ru" ? "ru" : "en", voice: typeof b.voice === "string" ? b.voice : undefined });
      if (!r.ok) return Response.json({ error: r.error }, { status: 409 });
      kick();
      return Response.json({ ok: true });
    }
    case "tick":
      return Response.json({ ok: true, did: await advance(id, falProvider(id)) });
    case "redo": {
      const what = b.what === "line" ? "line" : b.what === "clip" ? "clip" : null;
      if (!what || typeof b.shot !== "string") return Response.json({ error: "Say which shot and what to redo." }, { status: 400 });
      // Task 12: every redo says why (the share of fixes for the name is one of the launch numbers).
      const reason = FIX_REASONS.find((r) => r === b.reason) as FixReason | undefined;
      if (!reason) return Response.json({ error: `Say why: ${FIX_REASONS.join(", ")}.` }, { status: 400 });
      const ok = await redo(id, b.shot, what, typeof b.note === "string" ? b.note.slice(0, 200) : "", reason);
      if (ok) kick();
      return Response.json({ ok }, { status: ok ? 200 : 409 });
    }
    case "saying": {
      // The name is said wrong: a new spelling for the ear, every line with the name read again (a "name" fix).
      if (typeof b.saying !== "string") return Response.json({ error: "Type how the name is said." }, { status: 400 });
      const r = await changeSaying(id, b.saying);
      if (r.ok) kick();
      return r.ok ? Response.json(r) : Response.json({ error: r.error }, { status: 409 });
    }
    case "resume": {
      const ok = await resume(id);
      if (ok) kick();
      return Response.json({ ok }, { status: ok ? 200 : 409 });
    }
    case "approve": {
      const ok = await approve(id);
      return Response.json({ ok }, { status: ok ? 200 : 409 });
    }
    case "link": {
      const token = await deliveryLink(id);
      return token ? Response.json({ ok: true, url: `/watch?t=${token}` }) : Response.json({ error: "The movie isn't approved yet." }, { status: 409 });
    }
    case "deliver": {
      // The approved movie goes to the family: link + "your movie is ready" (or "updated") email.
      const r = await deliverMovie(id);
      if (!r.ok) return Response.json({ error: r.error }, { status: 409 });
      after(() => flushOutbox(id).then(() => undefined));
      return Response.json({ ok: true, url: `/watch?t=${r.token}` });
    }
    case "refund": {
      const r = await refundOrder(id, typeof b.note === "string" ? b.note.slice(0, 200) : "");
      after(() => flushOutbox(id).then(() => undefined));
      return r.ok ? Response.json(r) : Response.json({ error: r.error }, { status: 409 });
    }
    case "revoke": {
      const ok = await revokeDeliveryLink(id);
      return Response.json({ ok }, { status: ok ? 200 : 409 });
    }
    case "erase": {
      const report = await eraseOrder(id, typeof b.note === "string" ? b.note.slice(0, 200) : "");
      return report ? Response.json({ ok: true, report }) : Response.json({ error: "No such order." }, { status: 404 });
    }
    default:
      return Response.json({ error: "Unknown action." }, { status: 400 });
  }
}
