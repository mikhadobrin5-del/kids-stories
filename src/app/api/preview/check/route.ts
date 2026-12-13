import { CHECK_MODEL, FACE_CHECK_PROMPT, facePasses, falClient, falRun, parseFaceScore } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { isRef, readPhotoRefs, toUrl } from "@/lib/storage";

export const maxDuration = 60;

// Face check: does the child in a painted scene still look like the child in the photos?
// A vision model scores it 0–10 (about $0.002). The browser quietly repaints a scene that scores low
// before the family sees it. Fails open: when the check can't run, the scene passes.
export async function POST(request: Request) {
  // Same-origin check and a per-IP limit before the body is even read; the specific limit and budget come later.
  const early = guard(request, "api");
  if (early) return early;
  const body = (await request.json().catch(() => null)) as { photoRefs?: unknown; imageRef?: unknown } | null;
  const photos = readPhotoRefs(body);
  if (!photos || !isRef(body?.imageRef)) return Response.json({ error: "Invalid images." }, { status: 400 });
  const ticket = await admit(request, "check", "free", COST_CENTS.check);
  if (ticket.refused) return ticket.refused;

  try {
    const urls = await Promise.all([...photos, body.imageRef].map((r) => toUrl(r)));
    const r = await falClient().subscribe(CHECK_MODEL, {
      input: {
        model: process.env.FAL_CHECK_LLM || "google/gemini-3.8-flash",
        prompt: FACE_CHECK_PROMPT(photos.length),
        image_urls: urls,
        temperature: 0,
        max_tokens: 2000,
        reasoning: true, // the endpoint requires it for current Gemini models
      },
      ...falRun("face-check", "free"),
    });
    const out = (r.data as { output?: string })?.output ?? "";
    const score = parseFaceScore(out);
    if (score === null) console.error("face check: unreadable answer", out.slice(0, 200));
    return Response.json({ score, pass: facePasses(score), ...(score === null ? { note: out.slice(0, 200) } : {}) });
  } catch (e) {
    console.error("face check failed", e);
    const body = (e as { body?: unknown })?.body;
    const note = `${e instanceof Error ? e.message : "failed"} ${body ? JSON.stringify(body).slice(0, 300) : ""}`.trim();
    return Response.json({ score: null, pass: true, note });
  }
}
