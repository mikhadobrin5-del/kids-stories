import { IMAGE_MODEL, avatarPrompt, falClient, falRun, parseAge, parseLook } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { claimPreviewJobs, previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { readPhotoRefs, toUrl } from "@/lib/storage";

// Step 1 of the preview: turn the photo(s) into the hero portrait. Returns queue job ids to poll.
// The studio asks for several variants at once (`count`, up to 4, about $0.04 each) to pick the most alike.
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

  let fal: ReturnType<typeof falClient>;
  let imageUrls: string[];
  try {
    fal = falClient();
    imageUrls = await Promise.all(refs.map((r) => toUrl(r)));
  } catch (e) {
    console.error("avatar: could not prepare", e);
    await ticket.giveBack(); // nothing was sent to fal
    return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  }
  const { ok: jobs, failed } = await ticket.settle(
    COST_CENTS.image,
    Array.from({ length: count }, () =>
      fal.queue.submit(IMAGE_MODEL, {
        input: {
          prompt: avatarPrompt(look, refs.length, age),
          image_urls: imageUrls,
          aspect_ratio: "3:4",
          num_images: 1,
          output_format: "jpeg",
        },
        ...falRun(count > 1 ? "portrait-variant" : "portrait", count > 1 ? "studio" : "free"),
      }),
    ),
  );
  // Variants fal accepted are paid for: hand them over even if others failed.
  if (failed.length) console.error("avatar submit failed", failed.length, "of", count, failed[0]);
  if (!jobs.length) return Response.json({ error: "The studio is busy. Please try again in a minute." }, { status: 502 });
  const requestIds = jobs.map((j) => j.request_id);
  if (!(await claimPreviewJobs(draft, requestIds))) return previewGone();
  return Response.json({ requestId: requestIds[0], requestIds });
}
