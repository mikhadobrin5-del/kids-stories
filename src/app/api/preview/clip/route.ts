import { VIDEO_MODEL, clipPrompt, falClient, parseLook } from "@/lib/ai";
import { guard } from "@/lib/guard";
import { isRef, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Animates one preview frame into a 5-second clip: the "teaser" of the movie.
export async function POST(request: Request) {
  const refused = guard(request, "clip");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { imageRef?: unknown; story?: unknown; scene?: unknown; look?: unknown } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  const scene = story?.scenes.find((s) => s.key === body?.scene);
  if (!story || !scene) return Response.json({ error: "Unknown scene." }, { status: 400 });
  if (!isRef(body?.imageRef)) return Response.json({ error: "Invalid image." }, { status: 400 });

  try {
    const job = await falClient().queue.submit(VIDEO_MODEL, {
      input: { prompt: clipPrompt(scene.prompt, parseLook(body?.look)), image_url: await toUrl(body.imageRef), duration: "5" },
    });
    return Response.json({ requestId: job.request_id });
  } catch (e) {
    console.error("clip submit failed", e);
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
