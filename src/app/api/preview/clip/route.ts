import { VIDEO_MODEL, clipPrompt, falClient, falRun, parseAge, parseLook } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { claimPreviewJobs, previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { isRef, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Animates one preview frame into a moving clip: a 5-second teaser, or a 10-second shot
// (`long: true`) for the studio cut of the whole movie, which has its own, separate limit.
export async function POST(request: Request) {
  // Same-origin check and a per-IP limit before the body is even read; the specific limit and budget come later.
  const early = guard(request, "api");
  if (early) return early;
  // The preview this is for (X-Draft): a deleted one gets nothing new, and its jobs are claimed under it.
  const draft = request.headers.get("x-draft") ?? "";
  if (await previewDeleted(draft)) return previewGone();
  // A repeat of a request whose answer was lost (same X-Request-Key) gets that answer: no new job, no new spend (Q03).
  return replayable(request, () => submit(request, draft));
}

async function submit(request: Request, draft: string): Promise<Response> {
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

  let fal: ReturnType<typeof falClient>;
  let imageUrl: string;
  try {
    fal = falClient();
    imageUrl = await toUrl(body.imageRef);
  } catch (e) {
    console.error("clip: could not prepare", e);
    await ticket.giveBack(); // nothing was sent to fal
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
  const { each, failed } = await ticket.settle(long ? COST_CENTS.clip10 : COST_CENTS.clip5, [
    fal.queue.submit(VIDEO_MODEL, {
      input: { prompt: clipPrompt(scene.prompt, parseLook(body?.look), parseAge(body?.age)), image_url: imageUrl, duration: long ? "10" : "5" },
      ...falRun(long ? "shot-10s" : "teaser-5s", long ? "studio" : "free"),
    }),
  ]);
  if (!each[0]) {
    console.error("clip submit failed", failed[0]);
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
  if (!(await claimPreviewJobs(draft, [each[0].request_id]))) return previewGone();
  return Response.json({ requestId: each[0].request_id });
}
