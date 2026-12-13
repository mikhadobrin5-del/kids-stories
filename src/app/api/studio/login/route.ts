import { guard } from "@/lib/guard";
import { STUDIO_COOKIE, studioKeySet, studioToken } from "@/lib/studio";

// Unlocks the studio tools on this browser for 30 days (an httpOnly cookie), after the team types STUDIO_KEY.
export async function POST(request: Request) {
  const refused = guard(request, "studioLogin");
  if (refused) return refused;
  if (!studioKeySet()) return Response.json({ ok: true, open: true });
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const token = typeof body?.key === "string" ? studioToken(body.key) : null;
  if (!token) return Response.json({ error: "That key isn't right." }, { status: 401 });
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return Response.json(
    { ok: true },
    { headers: { "Set-Cookie": `${STUDIO_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure}` } },
  );
}
