import { type UploadEvent, deviceOf, trackNameCheck, trackUpload, trackVisit } from "@/lib/analytics";
import { guard } from "@/lib/guard";

// Anonymous events from the browser. Nothing else is accepted: no names, photos, files or free text.
// Task 10, the photo step: the family chose a first photo, a photo couldn't be used on their device (and why), an
// HEIC photo was converted. Counted once per preview and device (X-Draft is hashed, the device is a coarse class).
// Task 11, `visit`: a browser session opened a story's form while the frames test runs. Counted once per session,
// in the session's group; the random session id is only hashed, never stored.
// Task 12, `name_confirmed`: the family confirmed the name and the dedication they heard, with how long that took
// (milliseconds from the first listen). Counted once per preview; the name itself never comes here.
const FROM_BROWSER: UploadEvent[] = ["started", "rejected", "heic"];

export async function POST(request: Request) {
  const refused = guard(request, "events");
  if (refused) return refused;
  const body = await request.json().catch(() => null);
  if (body?.event === "visit") {
    if (typeof body.anon !== "string") return Response.json({ error: "Unknown event" }, { status: 400 });
    await trackVisit(body.anon);
    return new Response(null, { status: 204 });
  }
  if (body?.event === "name_confirmed") {
    const ms = typeof body.ms === "number" && Number.isFinite(body.ms) ? body.ms : undefined;
    await trackNameCheck("confirmed", request.headers.get("x-draft") ?? "", { ms });
    return new Response(null, { status: 204 });
  }
  const event = body?.event as UploadEvent;
  if (!FROM_BROWSER.includes(event)) return Response.json({ error: "Unknown event" }, { status: 400 });
  const reason = typeof body?.reason === "string" ? body.reason : undefined;
  await trackUpload(event, request.headers.get("x-draft") ?? "", deviceOf(request.headers.get("user-agent")), { reason });
  return new Response(null, { status: 204 });
}
