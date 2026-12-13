import { after } from "next/server";
import { falProvider } from "@/lib/fal-provider";
import { guard } from "@/lib/guard";
import { type Order, ORDER_ID, getOrder, listOrderIds, orderNumber } from "@/lib/orders";
import { advance, approve, capCents, redo, resume, startProduction } from "@/lib/production";
import { toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { isStudioAdmin } from "@/lib/studio";

export const maxDuration = 60;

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
    waiting: o.production ? [...o.production.shots.flatMap((s) => [s.clip, s.line]), o.production.master].filter((s) => s.status === "manual").length : 0,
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
    history: o.history,
    duplicates: o.stripe.duplicates,
    outbox: o.outbox.map(({ kind, status, attempts, lastError, sentAt }) => ({ kind, status, attempts, lastError, sentAt })),
    photos: await Promise.all(o.photoRefs.map(signed)),
    portrait: await signed(o.avatarRef),
    scenes: await Promise.all(o.sceneRefs.map(signed)),
    capCents: capCents(),
    production: p
      ? {
          lang: p.lang,
          voice: p.voice,
          costCents: p.costCents,
          qc: p.qc,
          runs: p.runs.slice(-60),
          master: { ...p.master, url: await signed(p.master.ref) },
          shots: await Promise.all(
            p.shots.map(async (s) => ({
              key: s.key,
              text: s.text,
              still: await signed(s.still),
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
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const o = ORDER_ID.test(id) ? await getOrder(id) : null;
    return o ? Response.json(await detail(o)) : Response.json({ error: "No such order." }, { status: 404 });
  }
  const orders = (await Promise.all((await listOrderIds(200)).map((x) => getOrder(x)))).filter((o): o is Order => o !== null);
  return Response.json({ orders: orders.map(summary) });
}

type Action = { action?: unknown; id?: unknown; shot?: unknown; what?: unknown; lang?: unknown; voice?: unknown; note?: unknown };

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
      const ok = await redo(id, b.shot, what, typeof b.note === "string" ? b.note.slice(0, 200) : "");
      if (ok) kick();
      return Response.json({ ok }, { status: ok ? 200 : 409 });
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
    default:
      return Response.json({ error: "Unknown action." }, { status: 400 });
  }
}
