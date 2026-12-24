import { falClient } from "@/lib/ai";
import { notSubmitted } from "@/lib/budget";
import { COMPOSE_MODEL, inspectMedia, resultUrl } from "@/lib/fal-provider";
import { admit, guard } from "@/lib/guard";
import { cleanName } from "@/lib/names";
import { fitMusic } from "@/lib/music-fit";
import { COST, SHOT_MS, composeTracks, filmCaptions, qcVerdict } from "@/lib/production";
import { isRef, toUrl } from "@/lib/storage";
import { type Story, getStory, personalize } from "@/lib/stories";
import { isStudio } from "@/lib/studio";

export const maxDuration = 60;

const ID = /^[0-9a-f-]{16,64}$/i;

// Studio tool: composes a finished studio cut into one MP4 exactly as a paid order's master is composed (the same
// tracks: shots back to back, each narrated line half a second into its shot, the story's music under all), plus its
// captions as WebVTT. The result is the landing page's sample movie (NEXT_PUBLIC_SAMPLE_*), published only with the
// family's permission. The files stay at fal, public by URL, like the story posters; the owner removes them there.

async function sources(list: unknown, count: number): Promise<string[] | null> {
  if (!Array.isArray(list) || list.length !== count || !list.every(isRef)) return null;
  return Promise.all(list.map((ref: string) => toUrl(ref, 6 * 3600)));
}

const linesOf = (story: Story, name: string, lang: "en" | "ru") =>
  story.scenes.map((sc) => personalize(lang === "ru" ? (sc.ru ?? sc.caption) : sc.caption, name));

/** Start composing: { story, name, lang, clips: [ref per scene], lines: [narrated line per scene] }. */
export async function POST(request: Request) {
  const ticket = await admit(request, "sample", "studio", COST.master);
  if (ticket.refused) return ticket.refused;
  const body = await request.json().catch(() => null);
  const story = getStory(String(body?.story ?? ""));
  const name = cleanName(String(body?.name ?? ""));
  const lang = body?.lang === "ru" ? "ru" : "en";
  const music = story?.music?.url;
  const n = story?.scenes.length ?? 0;
  const [clips, lines] = story ? await Promise.all([sources(body?.clips, n), sources(body?.lines, n)]).catch(() => [null, null]) : [null, null];
  if (!story || !music || !name || !clips || !lines) {
    await ticket.giveBack();
    return Response.json({ error: "Needs the story (with its soundtrack), the name, and one finished shot and narrated line per scene." }, { status: 400 });
  }
  const fal = falClient();
  let fitted: string;
  try {
    fitted = await fitMusic(music, n * SHOT_MS);
  } catch (e) {
    console.error("sample soundtrack failed", e);
    await ticket.giveBack(); // nothing was sent to the composer
    return Response.json({ error: "The soundtrack couldn't be prepared. Please try again." }, { status: 502 });
  }
  let requestId: string;
  try {
    ({ request_id: requestId } = await fal.queue.submit(COMPOSE_MODEL, { input: composeTracks(clips, lines, fitted) }));
  } catch (e) {
    console.error("sample compose submit failed", e);
    if (notSubmitted(e)) await ticket.giveBack();
    return Response.json({ error: "The studio couldn't start composing. Please try again." }, { status: 502 });
  }
  let captions: string | null = null;
  try {
    captions = await fal.storage.upload(new Blob([filmCaptions(linesOf(story, name, lang))], { type: "text/vtt" }));
  } catch (e) {
    console.error("sample captions upload failed", e);
  }
  return Response.json({ requestId, captions });
}

/** Is it composed yet? { state: "pending" } or { state: "done", url, qc } (the master's automatic checks). */
export async function GET(request: Request) {
  const refused = guard(request, "api");
  if (refused) return refused;
  if (!isStudio(request)) return Response.json({ error: "The studio is locked.", code: "studio_locked" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const id = params.get("id") ?? "";
  const story = getStory(params.get("story") ?? "");
  if (!ID.test(id) || !story) return Response.json({ error: "Bad request" }, { status: 400 });
  const fal = falClient();
  try {
    const status = await fal.queue.status(COMPOSE_MODEL, { requestId: id });
    if (status.status !== "COMPLETED") return Response.json({ state: "pending" });
    const r = await fal.queue.result(COMPOSE_MODEL, { requestId: id });
    const url = resultUrl("master", r.data);
    if (!url) return Response.json({ state: "failed", error: "no file in the result" });
    const info = await inspectMedia(url);
    return Response.json({ state: "done", url, info, qc: qcVerdict(info, story.scenes.length) });
  } catch (e) {
    console.error("sample compose check failed", id, e);
    const status = (e as { status?: unknown }).status;
    return Response.json({ state: typeof status === "number" && status >= 400 && status < 500 ? "failed" : "pending", error: (e as Error).message });
  }
}
