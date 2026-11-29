import { IMAGE_MODEL, falClient, scenePrompt } from "@/lib/ai";
import { isRef, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Step 2 of the preview: put the hero character into the story's 5 key scenes (in parallel).
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { avatarRef?: unknown; story?: unknown } | null;
  const story = typeof body?.story === "string" ? getStory(body.story) : undefined;
  if (!story) return Response.json({ error: "Unknown story." }, { status: 400 });
  if (!isRef(body?.avatarRef)) return Response.json({ error: "Invalid character image." }, { status: 400 });

  try {
    const avatarUrl = await toUrl(body.avatarRef);
    const fal = falClient();
    const jobs = await Promise.all(
      story.scenes.map(async (scene) => {
        const job = await fal.queue.submit(IMAGE_MODEL, {
          input: {
            prompt: scenePrompt(scene.prompt),
            image_urls: [avatarUrl],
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
