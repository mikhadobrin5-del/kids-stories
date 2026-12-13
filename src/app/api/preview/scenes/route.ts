import { IMAGE_MODEL, falClient, parseAge, parseLook, posterPrompt, scenePrompt } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit } from "@/lib/guard";
import { isRef, readPhotoRefs, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Step 2 of the preview: put the hero into the story's key scenes (in parallel).
// Each scene gets the approved portrait AND the real photos, so the face stays the child's own.
// `only` repaints just the named scenes (the studio's "Repaint" button), on its own limit.
// `poster: true` paints the story's vertical poster instead (for the site's story cards).
export async function POST(request: Request) {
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

  try {
    const [avatarUrl, ...photoUrls] = await Promise.all([body.avatarRef, ...photos].map((r) => toUrl(r)));
    const fal = falClient();
    if (poster) {
      const job = await fal.queue.submit(IMAGE_MODEL, {
        input: {
          prompt: posterPrompt(story.poster, story.outfit, look, photoUrls.length, age),
          image_urls: [avatarUrl, ...photoUrls],
          aspect_ratio: "3:4",
          num_images: 1,
          output_format: "jpeg",
        },
      });
      return Response.json({ jobs: [{ key: "poster", requestId: job.request_id }] });
    }
    const jobs = await Promise.all(
      (only ?? story.scenes).map(async (scene) => {
        const job = await fal.queue.submit(IMAGE_MODEL, {
          input: {
            prompt: scenePrompt(scene.prompt, story.outfit, look, photoUrls.length, age),
            image_urls: [avatarUrl, ...photoUrls],
            aspect_ratio: "21:9",
            num_images: 1,
            output_format: "jpeg",
          },
        });
        return { key: scene.key, requestId: job.request_id };
      }),
    );
    return Response.json({ jobs });
  } catch (e) {
    console.error("scene submit failed", e);
    await ticket.giveBack();
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
