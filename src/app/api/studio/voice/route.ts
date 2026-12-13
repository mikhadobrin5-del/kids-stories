import { VOICE_MODEL, falClient, falRun, firstAudioUrl } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { cleanName } from "@/lib/names";
import { dropPreviewJob, noteServerJob, previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { storeResult } from "@/lib/storage";
import { type Lang, type Story, getStory, personalize } from "@/lib/stories";
import { VOICES } from "@/lib/voices";

export const maxDuration = 120;

const DELETED = "deleted";

// Studio: narrate every scene of a story with the child's name, in English or Russian.
// One call per film (~600 characters, about $0.06). Lines are made in parallel, each knowing
// its neighbours so the voice flows from scene to scene.
export async function POST(request: Request) {
  // Same-origin check and a per-IP limit before the body is even read; the specific limit and budget come later.
  const early = guard(request, "api");
  if (early) return early;
  const body = (await request.json().catch(() => null)) as { story?: unknown; lang?: unknown; name?: unknown; voice?: unknown } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });
  const lang: Lang = body?.lang === "ru" ? "ru" : "en";
  const name = cleanName(body?.name);
  if (!name) return Response.json({ error: "Please enter the name the narrator should say." }, { status: 400 });
  const voice = VOICES.find((v) => v === body?.voice) ?? VOICES[0];

  // The recordings say the child's name, so they belong to the preview (X-Draft) and go when it is deleted.
  const draft = request.headers.get("x-draft") ?? "";
  if (await previewDeleted(draft)) return previewGone();
  // A repeat of a request whose answer was lost (same X-Request-Key) gets that answer: no new job, no new spend (Q03).
  return replayable(request, () => record(request, draft, story, lang, name, voice));
}

async function record(request: Request, draft: string, story: Story, lang: Lang, name: string, voice: string): Promise<Response> {
  const lines = story.scenes.map((sc) => personalize(lang === "ru" ? (sc.ru ?? sc.caption) : sc.caption, name));
  const ticket = await admit(request, "voice", "studio", COST_CENTS.voiceLine * lines.length);
  if (ticket.refused) return ticket.refused;
  try {
    const fal = falClient();
    // Every line settles before the answer (none is left storing a file after it), and a line deleted meanwhile
    // removes its own copy (Codex review, stage 4).
    const results = await Promise.allSettled(
      lines.map(async (text, i) => {
        const r = await fal.subscribe(VOICE_MODEL, {
          input: {
            text,
            voice, // multilingual v2 reads the language from the text (it rejects language_code)
            stability: 0.45,
            similarity_boost: 0.75,
            style: 0.35,
            speed: 0.92,
            previous_text: lines[i - 1],
            next_text: lines[i + 1],
          },
          ...falRun("narration", "studio"),
        });
        const url = firstAudioUrl(r.data);
        if (!url) throw new Error("no audio");
        // Noted before it is stored, checked after: a deletion either finds the job, or this line sees the deletion.
        await noteServerJob(draft, r.requestId);
        const ref = await storeResult(url, r.requestId, "mp3");
        if (await previewDeleted(draft)) {
          await dropPreviewJob(r.requestId);
          throw new Error(DELETED);
        }
        return `/api/media?ref=${encodeURIComponent(ref)}`;
      }),
    );
    if (results.some((x) => x.status === "rejected" && x.reason instanceof Error && x.reason.message === DELETED)) return previewGone();
    const failed = results.find((x) => x.status === "rejected");
    if (failed) throw failed.reason;
    const urls = results.map((x) => (x as PromiseFulfilledResult<string>).value);
    return Response.json({ urls, lang, name, voice });
  } catch (e) {
    console.error("voice failed", e);
    return Response.json({ error: "The narrator is busy. Please try again in a minute." }, { status: 502 });
  }
}
