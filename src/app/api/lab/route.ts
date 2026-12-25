import { IMAGE_MODEL, SHEET_POSES, falClient, falRun, parseAge, parseLook, scenePrompt, sheetPrompt, sheetScenePrompt } from "@/lib/ai";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { kv } from "@/lib/kv";
import { isRef, readPhotoRefs, toUrl } from "@/lib/storage";
import { getStory } from "@/lib/stories";

// Test branch only (never merged): is a hero sheet as good a source for frames as the portrait with the photos?
// Each step runs once and remembers its jobs, so the test can't cost more than 4 + 8 pictures.
const FRAMES = [
  ["space-explorer", 0],
  ["space-explorer", 3],
  ["ocean-quest", 4],
  ["dino-valley", 1],
] as const;

export async function POST(request: Request) {
  const early = guard(request, "api");
  if (early) return early;
  if (process.env.VERCEL_ENV === "production") return new Response("Not found", { status: 404 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const photos = readPhotoRefs(body);
  const sheet = Array.isArray(body?.sheet) ? body.sheet.filter(isRef) : [];
  const frames = body?.step === "frames";
  if (!photos || !isRef(body?.avatarRef) || (frames && sheet.length !== SHEET_POSES.length)) return Response.json({ error: "Bad input" }, { status: 400 });
  const slot = `lab:hero:${frames ? "frames" : "sheet"}`;
  if (!(await kv().set(slot, "running", { onlyIfAbsent: true, ttlSeconds: 30 * 24 * 3600 }))) {
    const made = await kv().get(slot);
    return made?.startsWith("[") ? Response.json({ jobs: JSON.parse(made) }) : Response.json({ error: "Already running" }, { status: 409 });
  }
  const count = frames ? FRAMES.length * 2 : SHEET_POSES.length;
  const ticket = await admit(request, "scenes", "free", COST_CENTS.image * count);
  if (ticket.refused) {
    await kv().del(slot);
    return ticket.refused;
  }
  const look = parseLook(body.look);
  const age = parseAge(body.age);
  const urls = (refs: string[]) => Promise.all(refs.map((r) => toUrl(r)));
  const [avatar, photoUrls, sheetUrls] = await Promise.all([toUrl(body.avatarRef), urls(photos), urls(sheet)]);
  const fal = falClient();
  const paint = (prompt: string, image_urls: string[], aspect_ratio: "3:4" | "21:9") =>
    fal.queue.submit(IMAGE_MODEL, { input: { prompt, image_urls, aspect_ratio, num_images: 1, output_format: "jpeg" }, ...falRun("hero-test", "free") });
  const plan = frames
    ? FRAMES.flatMap(([slug, i]) => {
        const story = getStory(slug)!;
        const scene = story.scenes[i];
        return [
          { key: `${slug}:${scene.key}`, method: "now", run: () => paint(scenePrompt(scene.prompt, story.outfit, look, photoUrls.length, age), [avatar, ...photoUrls], "21:9") },
          { key: `${slug}:${scene.key}`, method: "sheet", run: () => paint(sheetScenePrompt(scene.prompt, story.outfit, look, sheetUrls.length, age), sheetUrls, "21:9") },
        ];
      })
    : SHEET_POSES.map((p) => ({ key: p.key, method: "sheet", run: () => paint(sheetPrompt(p.view, look, photoUrls.length, age), [...photoUrls, avatar], "3:4") }));
  const { each, failed } = await ticket.settle(COST_CENTS.image, plan.map((p) => p.run()));
  if (failed.length) console.error("hero test submit failed", failed.length, failed[0]);
  const jobs = plan.map(({ key, method }, i) => ({ key, method, id: each[i]?.request_id ?? "" }));
  await kv().set(slot, JSON.stringify(jobs), { ttlSeconds: 30 * 24 * 3600 });
  return Response.json({ jobs });
}
