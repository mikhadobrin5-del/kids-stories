import { type UploadEvent, deviceOf, trackUpload } from "@/lib/analytics";
import { guard } from "@/lib/guard";

// Task 10: the photo step's anonymous events from the browser — the family chose a first photo, a photo couldn't be
// used on their device (and why), an HEIC photo was converted. Counted once per preview and device (X-Draft is
// hashed, the device is a coarse class). Nothing else is accepted: no names, photos, files or free text.
const FROM_BROWSER: UploadEvent[] = ["started", "rejected", "heic"];

export async function POST(request: Request) {
  const refused = guard(request, "events");
  if (refused) return refused;
  const body = await request.json().catch(() => null);
  const event = body?.event as UploadEvent;
  if (!FROM_BROWSER.includes(event)) return Response.json({ error: "Unknown event" }, { status: 400 });
  const reason = typeof body?.reason === "string" ? body.reason : undefined;
  await trackUpload(event, request.headers.get("x-draft") ?? "", deviceOf(request.headers.get("user-agent")), { reason });
  return new Response(null, { status: 204 });
}
