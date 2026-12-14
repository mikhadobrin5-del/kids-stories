import { after } from "next/server";
import { COST_CENTS } from "@/lib/budget";
import { admit, guard } from "@/lib/guard";
import { DRAFT_ID } from "@/lib/orders";
import { previewDeleted, previewGone } from "@/lib/privacy";
import { replayable } from "@/lib/replay";
import { PlanIn, type PlanInput, createTrailer, due, namesIn, renderTrailer, seconds, sniff, trailerFor } from "@/lib/trailer";

// The render runs after the answer (up to the function's limit): the family can close the page right away.
export const maxDuration = 300;

/** Layers, soundtrack and plan together: generous for 8 scene layers (PNG) and a minute of mono WAV. */
const MAX_BODY = 12_000_000;

const bad = (error: string, status = 400) => Response.json({ error }, { status });

// Task 13: the free trailer as a video file. The page sends what it draws (title card, end card, a caption layer per
// scene) and the soundtrack it mixes; the server animates the scene pictures and makes the MP4 in the background.
// The answer is the family's private link (/trailer?t=…), which works on any device.
export async function POST(request: Request) {
  const early = guard(request, "api");
  if (early) return early;
  const draft = request.headers.get("x-draft") ?? "";
  if (!DRAFT_ID.test(draft)) return bad("Please reload the page and try again.");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return bad("The trailer is too big to send.", 413);
  if (await previewDeleted(draft)) return previewGone();
  return replayable(request, () => create(request, draft));
}

async function create(request: Request, draft: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return bad("Please try again.");
  }
  let plan: PlanInput;
  try {
    const parsed = PlanIn.safeParse(JSON.parse(String(form.get("plan") ?? "")));
    if (!parsed.success) return bad("The trailer could not be read. Please reload the page and try again.");
    plan = parsed.data;
  } catch {
    return bad("The trailer could not be read. Please reload the page and try again.");
  }
  const files = new Map<string, { ext: "jpg" | "png" | "wav"; bytes: Uint8Array }>();
  let total = 0;
  for (const name of namesIn(plan)) {
    const f = form.get(name);
    if (!(f instanceof Blob)) return bad("Part of the trailer is missing. Please try again.");
    const bytes = new Uint8Array(await f.arrayBuffer());
    total += bytes.length;
    const ext = sniff(name, bytes);
    if (!ext || total > MAX_BODY) return bad("Part of the trailer could not be read. Please try again.");
    files.set(name, { ext, bytes });
  }
  const ticket = await admit(request, "trailer", "free", COST_CENTS.trailer);
  if (ticket.refused) return ticket.refused;
  let token: Awaited<ReturnType<typeof createTrailer>>;
  try {
    token = await createTrailer(draft, plan, files);
  } catch (e) {
    console.error("trailer: could not store its files", e);
    await ticket.giveBack();
    return bad("We couldn't start the video. Please try again in a minute.", 502);
  }
  if (token === "deleted") return previewGone();
  if (token === "limit") {
    await ticket.giveBack();
    return Response.json({ error: "You've already made several videos of this trailer. Your links above still work.", code: "limit" }, { status: 409 });
  }
  const t = token;
  after(() => renderTrailer(t).then(() => undefined));
  return Response.json({ token: t, url: `/trailer?t=${t}`, seconds: seconds(plan) });
}

// The private link's status, for the trailer page. Looking also restarts a render that was stopped (a function that
// hit its limit, a deploy): the video gets made as long as someone looks at the link.
export async function GET(request: Request) {
  const t = new URL(request.url).searchParams.get("t") ?? "";
  const job = await trailerFor(t);
  const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (!job) return Response.json({ status: "gone" }, { status: 404, headers });
  if (due(job)) after(() => renderTrailer(t).then(() => undefined));
  const status = job.status === "failed" ? "failed" : job.status === "done" ? "done" : "making";
  return Response.json({ status, story: job.story, seconds: seconds(job.plan) }, { headers });
}
