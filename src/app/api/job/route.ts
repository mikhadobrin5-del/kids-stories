import { IMAGE_MODEL, VIDEO_MODEL, falClient, firstImageUrl, firstVideoUrl } from "@/lib/ai";
import { dropPreviewJob, previewJobErased } from "@/lib/privacy";
import { extFromUrl, storeResult } from "@/lib/storage";

const ID = /^[0-9a-f-]{16,64}$/i;
export const maxDuration = 60; // copying a finished video into the bucket can take a few seconds

// Polled by the browser: has this image (or video) job finished yet?
// When it has, the result is copied into our bucket and returned as { ref, url }.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("id") ?? "";
  const video = params.get("kind") === "video";
  if (!ID.test(id)) return Response.json({ error: "Bad id" }, { status: 400 });
  const model = video ? VIDEO_MODEL : IMAGE_MODEL;

  const fal = falClient();
  try {
    const status = await fal.queue.status(model, { requestId: id });
    if (status.status !== "COMPLETED") return Response.json({ status: "pending" });
    // The family deleted this preview: never store its result (again), and make sure no earlier copy is left.
    if (await previewJobErased(id)) {
      await dropPreviewJob(id);
      return Response.json({ status: "failed" });
    }
    const result = await fal.queue.result(model, { requestId: id });
    const falUrl = video ? firstVideoUrl(result.data) : firstImageUrl(result.data);
    if (!falUrl) return Response.json({ status: "failed" });
    const ref = await storeResult(falUrl, id, extFromUrl(falUrl, video ? "mp4" : "jpg"));
    // Deleted while we were storing it: the deletion may have run before our copy landed, so remove it ourselves.
    if (await previewJobErased(id)) {
      await dropPreviewJob(id); // deleted now, or queued for the daily cron if storage refuses
      return Response.json({ status: "failed" });
    }
    const url = `/api/media?ref=${encodeURIComponent(ref)}`; // stable, same-origin (videos redirect to a signed URL)
    return Response.json({ status: "done", ref, url });
  } catch (e) {
    console.error("job check failed", id, e);
    return Response.json({ status: "failed" });
  }
}
