import { IMAGE_MODEL, falClient, falRun, parseAge, parseLook, posterPrompt, scenePrompt } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { claimPreviewJobs, previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { isRef, readPhotoRefs, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Step 2 of the preview: put the hero into the story's key scenes (in parallel).
// Each scene gets the approved portrait AND the real photos, so the face stays the child's own.
// `only` paints just the named scenes: one is a repaint ("Not like them? Repaint", the studio), on its own limit;
// several are a short preview (the frames test, task 11: the story's first two scenes).
// `poster: true` paints the story's vertical poster instead (for the site's story cards).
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
    avatarRef?: unknown;
    photoRefs?: unknown;
    story?: unknown;
    look?: unknown;
    age?: unknown;
    only?: unknown;
    poster?: unknown;
  } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });
  const only = Array.isArray(body?.only) ? story.scenes.filter((s) => (body.only as unknown[]).includes(s.key)) : null;
  if (only && !only.length) return Response.json({ error: "Unknown scene." }, { status: 400 });
  const poster = body?.poster === true;
  if (!isRef(body?.avatarRef)) return Response.json({ error: "Invalid character image." }, { status: 400 });
  const photos = Array.isArray(body?.photoRefs) ? readPhotoRefs(body) : [];
  if (photos === null) return Response.json({ error: "Invalid photos." }, { status: 400 });
  // Scenes and single repaints are the free preview; the story poster is a studio tool.
  const ticket = await admit(
    request,
    poster || (only && only.length === 1) ? "repaint" : "scenes",
    poster ? "studio" : "free",
    COST_CENTS.image * (poster ? 1 : (only ?? story.scenes).length),
  );
  if (ticket.refused) return ticket.refused;
  const look = parseLook(body?.look);
  const age = parseAge(body?.age);

  let fal: ReturnType<typeof falClient>;
  let avatarUrl: string;
  let photoUrls: string[];
  try {
    fal = falClient();
    [avatarUrl, ...photoUrls] = await Promise.all([body.avatarRef, ...photos].map((r) => toUrl(r)));
  } catch (e) {
    console.error("scenes: could not prepare", e);
    await ticket.giveBack(); // nothing was sent to fal
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
  const kind = poster ? "poster" : only && only.length === 1 ? "repaint" : "scene";
  const paint = (prompt: string, aspect: "3:4" | "21:9") =>
    fal.queue.submit(IMAGE_MODEL, {
      input: { prompt, image_urls: [avatarUrl, ...photoUrls], aspect_ratio: aspect, num_images: 1, output_format: "jpeg" },
      ...falRun(kind, poster ? "studio" : "free"),
    });

  if (poster) {
    const { each } = await ticket.settle(COST_CENTS.image, [paint(posterPrompt(story.poster, story.outfit, look, photoUrls.length, age), "3:4")]);
    if (!each[0]) return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
    if (!(await claimPreviewJobs(draft, [each[0].request_id]))) return previewGone();
    return Response.json({ jobs: [{ key: "poster", requestId: each[0].request_id }] });
  }
  const scenes = only ?? story.scenes;
  const { each, failed } = await ticket.settle(
    COST_CENTS.image,
    scenes.map((scene) => paint(scenePrompt(scene.prompt, story.outfit, look, photoUrls.length, age), "21:9")),
  );
  if (failed.length) console.error("scene submit failed", failed.length, "of", scenes.length, failed[0]);
  // Scenes fal accepted are paid for, so hand them over; a scene that couldn't be sent has an empty requestId
  // and shows as "will be painted for the full movie" (it can be repainted on its own).
  if (!each.some(Boolean)) return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  if (!(await claimPreviewJobs(draft, each.flatMap((x) => (x ? [x.request_id] : []))))) return previewGone();
  return Response.json({ jobs: scenes.map((scene, i) => ({ key: scene.key, requestId: each[i]?.request_id ?? "" })) });
}
