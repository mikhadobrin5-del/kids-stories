import { guard } from "@/lib/guard";
import { erasePreview } from "@/lib/privacy";

// "Delete my photos and preview" on the preview page. The browser sends the file references of its draft and the
// ids of its jobs; only preview and photo files can be erased this way (their random names prove the draft owns
// them), and a job still being collected is fenced so its result is never kept.
export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { refs?: unknown; jobs?: unknown } | null;
  if (!Array.isArray(body?.refs)) return Response.json({ error: "Nothing to delete." }, { status: 400 });
  try {
    const r = await erasePreview(body.refs, Array.isArray(body.jobs) ? body.jobs : []);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    console.error("erase preview failed", e);
    return Response.json({ error: "We couldn't delete everything right now. Please try again, or email us." }, { status: 502 });
  }
}
