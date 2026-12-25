import { familyCookie, familyItems, familyOf, leaveFamily } from "@/lib/family";
import { guard } from "@/lib/guard";
import { FAMILY_ENABLED } from "@/lib/offers";

const PRIVATE = { "Cache-Control": "no-store" };

/** "My movies": what the family signed in on this browser bought. */
export async function GET(request: Request) {
  const family = await familyOf(request); // read first: keeps this handler dynamic (never prerendered)
  if (!FAMILY_ENABLED) return new Response("Not found", { status: 404 });
  const refused = guard(request, "api");
  if (refused) return refused;
  if (!family) return Response.json({ error: "Please sign in.", code: "signed_out" }, { status: 401, headers: PRIVATE });
  return Response.json({ items: await familyItems(family) }, { headers: PRIVATE });
}

/** Signs this browser out. */
export async function DELETE(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  await leaveFamily(request);
  return Response.json({ ok: true }, { headers: { ...PRIVATE, "Set-Cookie": familyCookie("", 0) } });
}
