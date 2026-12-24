import { toUrl } from "@/lib/storage";
import { trailerFor } from "@/lib/trailer";

// The finished trailer behind a private link: a short-lived address of the file (10 minutes), as a download when
// asked. It stops working when the family deletes the preview.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const job = await trailerFor(params.get("t") ?? "");
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (!job || job.status !== "done" || !job.result) return new Response("This video is not available.", { status: 404, headers });
  const url = await toUrl(job.result, 600, params.get("download") === "1" ? "our-trailer.mp4" : undefined);
  return new Response(null, { status: 302, headers: { ...headers, Location: url } });
}
