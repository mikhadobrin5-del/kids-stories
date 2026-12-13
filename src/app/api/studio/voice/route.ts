import { VOICE_MODEL, falClient, falRun, firstAudioUrl } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { storeResult } from "@/lib/storage";
import { type Lang, getStory, personalize } from "@/lib/stories";
import { VOICES } from "@/lib/voices";

export const maxDuration = 120;

const NAME = /^[\p{L}][\p{L}\p{M} .'-]{0,39}$/u;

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
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!NAME.test(name)) return Response.json({ error: "Please enter the name the narrator should say." }, { status: 400 });
  const voice = VOICES.find((v) => v === body?.voice) ?? VOICES[0];

  const lines = story.scenes.map((sc) => personalize(lang === "ru" ? (sc.ru ?? sc.caption) : sc.caption, name));
  const ticket = await admit(request, "voice", "studio", COST_CENTS.voiceLine * lines.length);
  if (ticket.refused) return ticket.refused;
  try {
    const fal = falClient();
    const urls = await Promise.all(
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
        const ref = await storeResult(url, r.requestId, "mp3");
        return `/api/media?ref=${encodeURIComponent(ref)}`;
      }),
    );
    return Response.json({ urls, lang, name, voice });
  } catch (e) {
    console.error("voice failed", e);
    return Response.json({ error: "The narrator is busy. Please try again in a minute." }, { status: 502 });
  }
}
