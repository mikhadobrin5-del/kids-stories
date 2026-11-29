import { IMAGE_MODEL, avatarPrompt, falClient, parseLook } from "@/lib/ai";
import { guard } from "@/lib/guard";
import { readPhotoRefs, toUrl } from "@/lib/storage";

// Step 1 of the preview: turn the photo(s) into the hero portrait. Returns a queue job id to poll.
export async function POST(request: Request) {
  const refused = guard(request, "avatar");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as { photoRefs?: unknown; photoRef?: unknown; look?: unknown } | null;
  const refs = readPhotoRefs(body);
  if (!refs) return Response.json({ error: "Please add 1 to 3 photos." }, { status: 400 });
  const look = parseLook(body?.look);

  try {
    const job = await falClient().queue.submit(IMAGE_MODEL, {
      input: {
        prompt: avatarPrompt(look, refs.length),
        image_urls: await Promise.all(refs.map((r) => toUrl(r))),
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
