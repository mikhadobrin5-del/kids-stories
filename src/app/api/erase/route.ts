import { guard } from "@/lib/guard";
import { erasePreview } from "@/lib/privacy";

// "Delete my photos and preview" on the preview page. The browser sends the file references of its draft, the
// ids of its jobs and the draft id; only preview and photo files can be erased this way (their random names prove the draft owns
// them), and a job still being collected is fenced so its result is never kept.
export async function POST(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { refs?: unknown; jobs?: unknown; draft?: unknown } | null;
  if (!Array.isArray(body?.refs)) return Response.json({ error: "Nothing to delete." }, { status: 400 });
  try {
    // The draft id too: its unpaid order (a checkout page maybe open in another tab) goes with the preview, and a
    // paid one secures its own copies before the originals are deleted.
    const r = await erasePreview(body.refs, Array.isArray(body.jobs) ? body.jobs : [], typeof body.draft === "string" ? body.draft : "");
    return Response.json({ ok: true, ...r });
  } catch (e) {
    console.error("erase preview failed", e);
    return Response.json({ error: "We couldn't delete everything right now. Please try again, or email us." }, { status: 502 });
  }
}
