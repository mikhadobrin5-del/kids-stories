import { VOICE_MODEL, falClient, falRun, firstAudioUrl } from "@/lib/ai";
import { trackNameCheck } from "@/lib/analytics";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { rememberRecording } from "@/lib/name-recording";
import { cleanName } from "@/lib/names";
import { DRAFT_ID } from "@/lib/orders";
import { dropPreviewJob, noteServerJob, previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { storeResult } from "@/lib/storage";
import { CHECK_LANG, CHECK_VOICE, cleanDedication, cleanSaying, spoken } from "@/lib/voice-check";

export const maxDuration = 60;

// Task 12: the family hears the movie's last line, the dedication with the child's name, in the movie's voice, before
// paying. The recording is kept: once confirmed, the movie ends with it. One line, about 2¢, from the free preview's
// budget. The recording says the child's name, so it belongs to the preview (X-Draft) and goes when that is deleted.
export async function POST(request: Request) {
  // Same-origin check and a per-IP limit before the body is even read; the specific limit and budget come later.
  const early = guard(request, "api");
  if (early) return early;
  const body = (await request.json().catch(() => null)) as { name?: unknown; saying?: unknown; dedication?: unknown; again?: unknown } | null;
  const name = cleanName(body?.name);
  if (!name) return Response.json({ error: "Please check the child's name." }, { status: 400 });
  const saying = cleanSaying(body?.saying);
  if (saying === null) return Response.json({ error: "Please spell the name with letters only (for example MY-uh)." }, { status: 400 });
  const dedication = cleanDedication(body?.dedication);
  if (!dedication) return Response.json({ error: "Please keep the dedication to one short sentence, without links." }, { status: 400 });
  // The recording says the child's name: it must belong to a preview, so deleting the preview deletes it too.
  const draft = request.headers.get("x-draft") ?? "";
  if (!DRAFT_ID.test(draft)) return Response.json({ error: "Please reload the page and try again." }, { status: 400 });
  if (await previewDeleted(draft)) return previewGone();
  // A repeat of a request whose answer was lost (same X-Request-Key) gets that answer: no new job, no new spend (Q03).
  return replayable(request, () => record(request, draft, name, saying, dedication, body?.again === true));
}

async function record(request: Request, draft: string, name: string, saying: string, dedication: string, again: boolean): Promise<Response> {
  const ticket = await admit(request, "voicecheck", "free", COST_CENTS.voiceLine);
  if (ticket.refused) return ticket.refused;
  const text = spoken(dedication, name, saying);
  let fal: ReturnType<typeof falClient>;
  try {
    fal = falClient();
  } catch (e) {
    console.error("voice check: could not prepare", e);
    await ticket.giveBack(); // nothing was sent to fal
    return Response.json({ error: "The narrator is busy. Please try again in a minute." }, { status: 502 });
  }
  try {
    const r = await fal.subscribe(VOICE_MODEL, {
      // The movie's narration settings (production uses the same), so this is what the movie sounds like.
      input: { text, voice: CHECK_VOICE, stability: 0.45, similarity_boost: 0.75, style: 0.35, speed: 0.92 },
      ...falRun("namecheck", "free"),
    });
    const url = firstAudioUrl(r.data);
    if (!url) throw new Error("no audio");
    // Noted before it is stored, checked after: a deletion either finds the job, or this sees the deletion.
    await noteServerJob(draft, r.requestId);
    const ref = await storeResult(url, r.requestId, "mp3");
    if (await previewDeleted(draft)) {
      await dropPreviewJob(r.requestId);
      return previewGone();
    }
    // What it says, so checkout can tell this is the recording the family heard (only a hash is kept).
    await rememberRecording(ref, { draft, name, saying, dedication, voice: CHECK_VOICE, lang: CHECK_LANG });
    await trackNameCheck(again ? "changed" : "heard", draft);
    return Response.json({ ref, url: `/api/media?ref=${encodeURIComponent(ref)}`, text, voice: CHECK_VOICE, lang: CHECK_LANG });
  } catch (e) {
    console.error("voice check failed", e);
    return Response.json({ error: "The narrator is busy. Please try again in a minute." }, { status: 502 });
  }
}
