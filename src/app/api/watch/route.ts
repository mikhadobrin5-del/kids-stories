import { movieForToken } from "@/lib/privacy";
import { toUrl } from "@/lib/storage";

// The family's private link to the finished movie. It redirects to a short-lived signed address of the file
// (10 minutes), so a revoked link stops working at once and the file's own address is never handed out.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams; // read first: keeps this handler dynamic (never prerendered)
  const found = await movieForToken(params.get("t") ?? "");
  if (!found) return new Response("This link is no longer active. Please contact us for a new one.", { status: 404 });
  const download = params.get("download") === "1";
  const url = await toUrl(found.ref, 600, download ? "my-movie.mp4" : undefined);
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
