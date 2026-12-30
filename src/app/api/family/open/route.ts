import { SESSION_TTL, familyCookie, openFamily } from "@/lib/family";
import { guard } from "@/lib/guard";
import { FAMILY_ENABLED } from "@/lib/offers";

// The button on the page an emailed link opens: trades the link for this browser's session cookie.
export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  if (!FAMILY_ENABLED) return new Response("Not found", { status: 404 });
  const body = (await request.json().catch(() => null)) as { k?: unknown } | null;
  const session = typeof body?.k === "string" ? await openFamily(body.k) : null;
  if (!session) return Response.json({ error: "This link was already used or has expired. Ask for a new one below." }, { status: 410 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store", "Set-Cookie": familyCookie(session, SESSION_TTL) } });
}
