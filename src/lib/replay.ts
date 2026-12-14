import "server-only";
import { kv } from "@/lib/kv";
import { DRAFT_ID } from "@/lib/orders";

// Audit check Q03: a phone loses its network right after a paid request went out, or the tab is reloaded. The browser
// sends the request again with the same key (X-Request-Key, kept in the draft until the answer arrives); the server
// answers with what it answered the first time: no new job and no new spend.

const KEY = /^[0-9a-f-]{16,64}$/i;
const KEEP = 24 * 3600; // a family may come back to the tab the next day
const LOCK = 10 * 60; // longer than any of these requests runs

type Stored = { status: number; body: string };

const answer = (raw: string) => {
  const s = JSON.parse(raw) as Stored;
  return new Response(s.body, { status: s.status, headers: { "content-type": "application/json", "x-replayed": "1" } });
};

/**
 * Runs `run` once per request key and draft; a repeat gets the stored answer. Only a successful answer is kept: after
 * an error nothing was spent (or the money was given back), so a repeat simply runs again. A repeat that arrives
 * while the first is still running is told to try again in a moment. Without a key it just runs.
 */
export async function replayable(request: Request, run: () => Promise<Response>): Promise<Response> {
  const key = request.headers.get("x-request-key") ?? "";
  const draft = request.headers.get("x-draft") ?? "";
  if (!KEY.test(key) || !DRAFT_ID.test(draft)) return run();
  const base = `replay:${draft.toLowerCase()}:${key.toLowerCase()}`;
  const done = await kv().get(`${base}:done`);
  if (done) return answer(done);
  if (!(await kv().set(`${base}:lock`, "1", { onlyIfAbsent: true, ttlSeconds: LOCK }))) {
    const late = await kv().get(`${base}:done`);
    if (late) return answer(late);
    return Response.json({ error: "Still working on it. Please try again in a moment.", code: "in_progress" }, { status: 409 });
  }
  let res: Response;
  try {
    res = await run();
  } catch (e) {
    await kv().del(`${base}:lock`).catch(() => undefined);
    throw e;
  }
  if (res.ok) {
    const stored: Stored = { status: res.status, body: await res.clone().text() };
    await kv()
      .set(`${base}:done`, JSON.stringify(stored), { ttlSeconds: KEEP })
      .catch((e) => console.error("replay: answer not kept", e)); // the answer still goes out; a repeat would run again
  } else await kv().del(`${base}:lock`).catch(() => undefined);
  return res;
}
