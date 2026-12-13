import { IMAGE_MODEL, avatarPrompt, falClient, parseAge, parseLook } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit } from "@/lib/guard";
import { readPhotoRefs, toUrl } from "@/lib/storage";

// Step 1 of the preview: turn the photo(s) into the hero portrait. Returns queue job ids to poll.
// The studio asks for several variants at once (`count`, up to 4, about $0.04 each) to pick the most alike.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    photoRefs?: unknown;
    photoRef?: unknown;
    look?: unknown;
    age?: unknown;
    count?: unknown;
  } | null;
  const count = typeof body?.count === "number" ? Math.min(4, Math.max(1, Math.round(body.count))) : 1;
  const refs = readPhotoRefs(body);
  if (!refs) return Response.json({ error: "Please add 1 to 4 photos." }, { status: 400 });
  // One portrait is part of the free preview; several variants at once is a studio tool.
  const ticket = await admit(request, count > 1 ? "portraits" : "avatar", count > 1 ? "studio" : "free", COST_CENTS.image * count);
  if (ticket.refused) return ticket.refused;
  const look = parseLook(body?.look);
  const age = parseAge(body?.age);

  try {
    const fal = falClient();
    const imageUrls = await Promise.all(refs.map((r) => toUrl(r)));
    const jobs = await Promise.all(
      Array.from({ length: count }, () =>
        fal.queue.submit(IMAGE_MODEL, {
          input: {
            prompt: avatarPrompt(look, refs.length, age),
            image_urls: imageUrls,
            aspect_ratio: "3:4",
            num_images: 1,
            output_format: "jpeg",
          },
        }),
      ),
    );
    const requestIds = jobs.map((j) => j.request_id);
    return Response.json({ requestId: requestIds[0], requestIds });
  } catch (e) {
    console.error("avatar submit failed", e);
    await ticket.giveBack();
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
}
