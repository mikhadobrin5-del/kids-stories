import { IMAGE_MODEL, avatarPrompt, falClient, firstImageUrl, parseAge, parseLook, scenePrompt } from "@/lib/ai";
import { guard } from "@/lib/guard";
import { refineFace, scoreFace, swapFace } from "@/lib/likeness";
import { isRef, readPhotoRefs, storeResult, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

export const maxDuration = 120;

// Likeness lab: one step of a comparison run, done synchronously so the lab page stays simple.
//   paint    – one scene, from the portrait and photos (model: current or Nano Banana Pro)
//   portrait – the hero portrait (same choice of model)
//   refine   – face pass on a finished scene (crop, repaint the face from the photos, blend back)
//   swap     – ready-made face swap onto a finished scene
//   check    – face-check score of any image (own limit, so a test run doesn't eat the preview's)
const MODELS: Record<string, string> = { current: IMAGE_MODEL, pro: "fal-ai/nano-banana-pro/edit" };

export async function POST(request: Request) {
  const refused = guard(request, "lab");
  if (refused) return refused;
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const photos = readPhotoRefs(body as { photoRefs?: unknown });
  if (!body || !photos) return Response.json({ error: "Invalid photos." }, { status: 400 });
  const op = body.op;
  const model = MODELS[typeof body.model === "string" ? body.model : "current"] ?? IMAGE_MODEL;
  const age = parseAge(body.age);
  const look = parseLook(body.look);

  try {
    const photoUrls = await Promise.all(photos.map((r) => toUrl(r)));
    const fal = falClient();
    let falUrl: string | null = null;
    let extra: Record<string, unknown> = {};

    if (op === "check") {
      if (!isRef(body.imageRef)) return Response.json({ error: "Invalid image." }, { status: 400 });
      const judge = typeof body.judge === "string" ? body.judge : undefined;
      const llm = typeof body.llm === "string" && /^[a-z0-9-]+\/[a-z0-9.:-]+$/i.test(body.llm) ? body.llm : undefined;
      return Response.json(await scoreFace(photoUrls, await toUrl(body.imageRef), { judge, llm }));
    }

    if (op === "portrait") {
      const r = await fal.subscribe(model, {
        input: { prompt: avatarPrompt(look, photos.length, age), image_urls: photoUrls, aspect_ratio: "3:4", num_images: 1, output_format: "jpeg" },
      });
      falUrl = firstImageUrl(r.data);
    } else if (op === "paint") {
      const story = typeof body.story === "string" ? getStory(body.story) : undefined;
      const scene = story?.scenes.find((s) => s.key === body.scene);
      if (!story || !scene || !isRef(body.avatarRef)) return Response.json({ error: "Unknown scene." }, { status: 400 });
      const avatarUrl = await toUrl(body.avatarRef);
      const r = await fal.subscribe(model, {
        input: {
          prompt: scenePrompt(scene.prompt, story.outfit, look, photos.length, age),
          image_urls: [avatarUrl, ...photoUrls],
          aspect_ratio: "21:9",
          num_images: 1,
          output_format: "jpeg",
        },
      });
      falUrl = firstImageUrl(r.data);
    } else if (op === "refine") {
      if (!isRef(body.imageRef)) return Response.json({ error: "Invalid image." }, { status: 400 });
      const r = await refineFace({ sceneUrl: await toUrl(body.imageRef), photoUrls, age, model });
      falUrl = r.url;
      extra = { box: r.box };
    } else if (op === "swap") {
      if (!isRef(body.imageRef)) return Response.json({ error: "Invalid image." }, { status: 400 });
      const face = typeof body.face === "number" ? photoUrls[body.face] : photoUrls[0];
      falUrl = await swapFace({ sceneUrl: await toUrl(body.imageRef), faceUrl: face ?? photoUrls[0] });
    } else {
      return Response.json({ error: "Unknown step." }, { status: 400 });
    }

    if (!falUrl) return Response.json({ error: "No image came back." }, { status: 502 });
    const ref = await storeResult(falUrl, crypto.randomUUID(), "jpg");
    return Response.json({ ref, url: `/api/media?ref=${encodeURIComponent(ref)}`, ...extra });
  } catch (e) {
    console.error("lab step failed", op, e);
    const detail = (e as { body?: unknown })?.body;
    return Response.json(
      { error: `${e instanceof Error ? e.message : "failed"} ${detail ? JSON.stringify(detail).slice(0, 300) : ""}`.trim() },
      { status: 502 },
    );
  }
}
