import { siteSource } from "@/lib/site-files";
import { keepSiteFile, toUrl } from "@/lib/storage";

export const maxDuration = 60;

// The site's own pictures and sample film, from our bucket (src/lib/site-files.ts). Pictures and captions are streamed
// from our address and cached for long; the film is a redirect to a signed link (browsers ask for it in parts).
// If our bucket can't be reached, the visitor gets the source address instead of a broken picture.
export async function GET(_request: Request, ctx: RouteContext<"/api/site/[name]">) {
  const { name } = await ctx.params;
  const source = siteSource(name);
  if (!source) return new Response("Not found", { status: 404 });
  try {
    const url = await toUrl(await keepSiteFile(name, source), 24 * 3600);
    if (name.endsWith(".mp4")) return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "public, max-age=3600" } });
    const file = await fetch(url);
    if (!file.ok) throw new Error(`bucket answered ${file.status}`);
    return new Response(file.body, {
      headers: {
        "Content-Type": file.headers.get("content-type") ?? "application/octet-stream",
        "Cache-Control": "public, max-age=604800, s-maxage=31536000",
        "X-Site-File": "bucket",
      },
    });
  } catch (e) {
    console.error(`site file ${name}`, e);
    return new Response(null, { status: 302, headers: { Location: source, "Cache-Control": "no-store" } });
  }
}
