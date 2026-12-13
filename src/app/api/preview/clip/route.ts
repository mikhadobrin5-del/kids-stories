import { VIDEO_MODEL, clipPrompt, falClient, parseAge, parseLook } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit } from "@/lib/guard";
import { isRef, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Animates one preview frame into a moving clip: a 5-second teaser, or a 10-second shot
// (`long: true`) for the studio cut of the whole movie, which has its own, separate limit.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    imageRef?: unknown;
    story?: unknown;
    scene?: unknown;
    look?: unknown;
    long?: unknown;
    age?: unknown;
  } | null;
  const long = body?.long === true;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  const scene = story?.scenes.find((s) => s.key === body?.scene);
  if (!story || !scene) return Response.json({ error: "Unknown scene." }, { status: 400 });
  if (!isRef(body?.imageRef)) return Response.json({ error: "Invalid image." }, { status: 400 });
  // The 5-second teaser is part of the free preview; 10-second shots for the whole movie are a studio tool.
  const ticket = await admit(request, long ? "film" : "clip", long ? "studio" : "free", long ? COST_CENTS.clip10 : COST_CENTS.clip5);
  if (ticket.refused) return ticket.refused;

  try {
    const job = await falClient().queue.submit(VIDEO_MODEL, {
      input: { prompt: clipPrompt(scene.prompt, parseLook(body?.look), parseAge(body?.age)), image_url: await toUrl(body.imageRef), duration: long ? "10" : "5" },
    });
    return Response.json({ requestId: job.request_id });
  } catch (e) {
    console.error("clip submit failed", e);
    await ticket.giveBack();
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
