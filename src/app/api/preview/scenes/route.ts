import { IMAGE_MODEL, falClient, parseLook, scenePrompt } from "@/lib/ai";
import { guard } from "@/lib/guard";
import { isRef, readPhotoRefs, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Step 2 of the preview: put the hero into the story's 5 key scenes (in parallel).
// Each scene gets the approved portrait AND the real photos, so the face stays the child's own.
export async function POST(request: Request) {
  const refused = guard(request, "scenes");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as {
    avatarRef?: unknown;
    photoRefs?: unknown;
    story?: unknown;
    look?: unknown;
  } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });
  if (!isRef(body?.avatarRef)) return Response.json({ error: "Invalid character image." }, { status: 400 });
  const photos = Array.isArray(body?.photoRefs) ? readPhotoRefs(body) : [];
  if (photos === null) return Response.json({ error: "Invalid photos." }, { status: 400 });
  const look = parseLook(body?.look);

  try {
    const [avatarUrl, ...photoUrls] = await Promise.all([body.avatarRef, ...photos].map((r) => toUrl(r)));
    const fal = falClient();
    const jobs = await Promise.all(
      story.scenes.map(async (scene) => {
        const job = await fal.queue.submit(IMAGE_MODEL, {
          input: {
            prompt: scenePrompt(scene.prompt, story.outfit, look, photoUrls.length),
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
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
