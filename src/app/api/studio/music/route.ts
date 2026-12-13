import { MUSIC_MODEL, falClient, falRun, firstAudioUrl } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { storeResult } from "@/lib/storage";
import { getStory } from "@/lib/stories";

export const maxDuration = 300;

// Studio: compose a story's soundtrack. Done once per story (about $1.20 for 90 seconds);
// the result is then pinned in stories.ts (`music.url`) and reused for every child's movie.
export async function POST(request: Request) {
  // Same-origin check and a per-IP limit before the body is even read; the specific limit and budget come later.
  const early = guard(request, "api");
  if (early) return early;
  const body = (await request.json().catch(() => null)) as { story?: unknown } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  if (!story?.music) return Response.json({ error: "This story has no soundtrack yet." }, { status: 400 });
  if (story.music.url) return Response.json({ url: story.music.url });
  const ticket = await admit(request, "music", "studio", COST_CENTS.music);
  if (ticket.refused) return ticket.refused;

  try {
    const r = await falClient().subscribe(MUSIC_MODEL, {
      input: { prompt: story.music.prompt, music_length_ms: 90_000, force_instrumental: true, output_format: "mp3_44100_128" },
      // The soundtrack is reused for every child's movie, so it must not expire.
      ...falRun("music", "studio"),
      storageSettings: { expiresIn: "never" },
    });
    const url = firstAudioUrl(r.data);
    if (!url) throw new Error("no audio");
    const ref = await storeResult(url, r.requestId, "mp3");
    return Response.json({ url: `/api/media?ref=${encodeURIComponent(ref)}`, ref });
  } catch (e) {
    console.error("music failed", e);
    return Response.json({ error: "The composer is busy. Please try again in a minute." }, { status: 502 });
  }
}
