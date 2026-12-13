import { isRef, toUrl } from "@/lib/storage";

// Stable, same-origin address for generated preview media: /api/media?ref=…
// - Images are streamed through us, so the browser can draw them on a <canvas>
//   (the free trailer) without CORS problems, and the link never expires.
// - Videos and audio are redirected to a fresh signed URL (too big to proxy through a function).
// The child's original photo (photos/) and a paid order's files (orders/) are never served here.
export async function GET(request: Request) {
  const ref = new URL(request.url).searchParams.get("ref");
  if (!isRef(ref) || ref.startsWith("b2:photos/")) return new Response("Not found", { status: 404 });

  const isVideo = /\.(mp4|mp3|wav)(?:$|\?)/i.test(ref);
  try {
    const target = await toUrl(ref, 6 * 3600);
    if (isVideo) return Response.redirect(target, 302);

    const upstream = await fetch(target);
    const type = upstream.headers.get("content-type") ?? "";
    if (!upstream.ok || !type.startsWith("image/")) return new Response("Not found", { status: 404 });
    return new Response(upstream.body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": "private, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    console.error("media failed", e);
    return new Response("Unavailable", { status: 502 });
  }
}
