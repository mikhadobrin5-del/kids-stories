import { IMAGE_MODEL, VIDEO_MODEL, falClient, firstImageUrl, firstVideoUrl } from "@/lib/ai";

const ID = /^[0-9a-f-]{16,64}$/i;

// Polled by the browser: has this image (or video) job finished yet?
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
    const result = await fal.queue.result(model, { requestId: id });
    const url = video ? firstVideoUrl(result.data) : firstImageUrl(result.data);
    return Response.json(url ? { status: "done", url } : { status: "failed" });
  } catch (e) {
    console.error("job check failed", id, e);
    return Response.json({ status: "failed" });
  }
}
