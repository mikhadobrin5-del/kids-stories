import { movieForToken } from "@/lib/privacy";
import { filmCaptions, shotMs } from "@/lib/production";
import { toUrl } from "@/lib/storage";

// The family's private link to the finished movie. It redirects to a short-lived signed address of the file
// (10 minutes), so a revoked link stops working at once and the file's own address is never handed out.
// Task 13: `part=cover` is the movie's cover picture (its first scene), `part=captions` its WebVTT captions, made from
// the movie's own lines with the name as the family typed it. Both stop with the link.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams; // read first: keeps this handler dynamic (never prerendered)
  const found = await movieForToken(params.get("t") ?? "");
  if (!found) return new Response("This link is no longer active. Please contact us for a new one.", { status: 404 });
  const part = params.get("part");
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  const p = found.order.production!;
  if (part === "captions") {
    const vtt = filmCaptions(
      p.shots.map((s) => s.text),
      p.shots.map(shotMs),
    );
    return new Response(vtt, { headers: { ...headers, "Content-Type": "text/vtt; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
  }
  if (part === "cover") {
    const still = p.shots.find((s) => s.still)?.still ?? "";
    if (!still) return new Response("No cover", { status: 404, headers });
    return new Response(null, { status: 302, headers: { ...headers, Location: await toUrl(still, 600) } });
  }
  const download = params.get("download") === "1";
  const url = await toUrl(found.ref, 600, download ? "my-movie.mp4" : undefined);
  return new Response(null, { status: 302, headers: { ...headers, Location: url } });
}
