import { MUSIC_MODEL, falClient, falRun, firstAudioUrl } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { kv } from "@/lib/kv";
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
  // One order per story at a time, and its result kept for an hour: if the answer is lost (the page was left while
  // composing), asking again gives the same track instead of paying for another one.
  const slot = `music:${story.slug}`;
  if (!(await kv().set(slot, "composing", { onlyIfAbsent: true, ttlSeconds: maxDuration + 30 }))) {
    await ticket.giveBack();
    const made = await kv().get(slot);
    if (made?.startsWith("https://")) return Response.json({ url: made });
    return Response.json({ error: "This story's music is being composed. Ask again in a minute." }, { status: 409 });
  }

  try {
    const r = await falClient().subscribe(MUSIC_MODEL, {
      input: { prompt: story.music.prompt, music_length_ms: 90_000, force_instrumental: true, output_format: "mp3_44100_128" },
      // The soundtrack is reused for every child's movie, so it must not expire.
      ...falRun("music", "studio"),
      storageSettings: { expiresIn: "never" },
    });
    const url = firstAudioUrl(r.data);
    if (!url) throw new Error("no audio");
    // Not copied into our bucket's previews/ (cleared after 31 days): this address is the one to pin, and it stays.
    await kv().set(slot, url, { ttlSeconds: 3600 });
    return Response.json({ url });
  } catch (e) {
    console.error("music failed", e);
    await kv().del(slot).catch(() => undefined); // may be ordered again
    return Response.json({ error: "The composer is busy. Please try again in a minute." }, { status: 502 });
  }
}
