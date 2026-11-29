import { IMAGE_MODEL, avatarPrompt, falClient } from "@/lib/ai";
import { isRef, toUrl } from "@/lib/storage";

// Step 1 of the preview: turn the photo into the hero character. Returns a queue job id to poll.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { photoRef?: unknown } | null;
  if (!isRef(body?.photoRef)) return Response.json({ error: "Invalid photo." }, { status: 400 });

  try {
    const job = await falClient().queue.submit(IMAGE_MODEL, {
      input: {
        prompt: avatarPrompt(),
        image_urls: [await toUrl(body.photoRef)],
        aspect_ratio: "3:4",
        num_images: 1,
        output_format: "jpeg",
      },
    });
    return Response.json({ requestId: job.request_id });
  } catch (e) {
    console.error("avatar submit failed", e);
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
