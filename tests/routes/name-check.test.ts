import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";

// Task 12: the family hears the movie's last line with the name before paying. A fake fal records what the narrator
// was asked to read; nothing is spent for real.
const { fal, calls } = vi.hoisted(() => {
  const calls: { subscribe: { model: string; input: Record<string, unknown> }[] } = { subscribe: [] };
  let n = 0;
  const fal = {
    fail: false,
    subscribe: async (model: string, opts: { input: Record<string, unknown> }) => {
      calls.subscribe.push({ model, input: opts.input });
      if (fal.fail) throw new Error("busy");
      n++;
      return { requestId: `0b5e8c1a-7d2f-4c3e-9a10-${String(n).padStart(12, "0")}`, data: { audio: { url: `https://v3.fal.media/files/line-${n}.mp3` } } };
    },
  };
  return { fal, calls };
});
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), falClient: () => fal }));
// The desk nudges the worker after answering (`after`); outside a request there is nothing to run it.
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));

import { POST as events } from "@/app/api/events/route";
import { POST as voiceCheck } from "@/app/api/preview/voice-check/route";
import { dayReport } from "@/lib/analytics";
import { spentToday } from "@/lib/budget";
import { recordingSays } from "@/lib/name-recording";
import { erasePreview } from "@/lib/privacy";

const DRAFT = "0123456789abcdef0123";
let ip = 0;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.7.0.${++ip}`, "x-draft": DRAFT, ...headers },
    body: JSON.stringify(body),
  });
const ask = { name: "Zorbalina", saying: "ZOR-ba-lee-na", dedication: "This movie is for Zorbalina, with love from Dad." };
const today = () => new Date().toISOString().slice(0, 10);

beforeEach(() => {
  setKvForTests(new MemoryKv());
  calls.subscribe.length = 0;
  fal.fail = false;
  vi.stubEnv("ANALYTICS_SALT", "salt");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("hearing the name before paying (task 12)", () => {
  it("reads the dedication with the family's spelling, in the movie's voice, and remembers what it said", async () => {
    const r = await voiceCheck(post("/api/preview/voice-check", ask));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toMatchObject({ text: "This movie is for ZOR-ba-lee-na, with love from Dad.", voice: "George", lang: "en" });
    expect(body.url).toBe(`/api/media?ref=${encodeURIComponent(body.ref)}`);
    expect(calls.subscribe[0].input).toMatchObject({ text: body.text, voice: "George", speed: 0.92, stability: 0.45 });
    expect(await spentToday("free")).toBe(2); // one line, from the free previews' budget
    // Checkout can tell this recording says exactly this, for this preview only.
    const heard = { draft: DRAFT, name: ask.name, saying: ask.saying, dedication: ask.dedication };
    expect(await recordingSays(body.ref, heard)).toMatchObject({ voice: "George", lang: "en" });
    expect(await recordingSays(body.ref, { ...heard, saying: "" })).toBeNull();
    expect(await recordingSays(body.ref, { ...heard, draft: "fedcba9876543210fedc" })).toBeNull();
  });

  it("a name said as written is read as written", async () => {
    const r = await voiceCheck(post("/api/preview/voice-check", { ...ask, saying: "" }));
    expect((await r.json()).text).toBe(ask.dedication);
  });

  it("refuses what can't be a name, a spelling or a short line, and a request without its preview", async () => {
    const bad = [
      { ...ask, name: "Max😀" },
      { ...ask, saying: "ZOR<b>" },
      { ...ask, saying: "1234" },
      { ...ask, dedication: "" },
      { ...ask, dedication: "x".repeat(81) },
      { ...ask, dedication: "Order more at shop.com now" },
      { ...ask, dedication: "Write to me@site.test" },
    ];
    for (const b of bad) expect((await voiceCheck(post("/api/preview/voice-check", b))).status).toBe(400);
    expect((await voiceCheck(post("/api/preview/voice-check", ask, { "x-draft": "" }))).status).toBe(400);
    expect(calls.subscribe).toHaveLength(0);
    expect(await spentToday("free")).toBe(0);
  });

  it("gives the money back when the narrator can't be reached, and a deleted preview gets nothing", async () => {
    fal.fail = true;
    expect((await voiceCheck(post("/api/preview/voice-check", ask))).status).toBe(502);
    fal.fail = false;
    await erasePreview([], [], DRAFT);
    const gone = await voiceCheck(post("/api/preview/voice-check", ask));
    expect(gone.status).toBe(410);
    expect(calls.subscribe).toHaveLength(1); // the failed one only
  });

  it("a repeat of a lost request gets the same recording (no second job)", async () => {
    const key = { "x-request-key": "c7a6a1de-2f55-4f61-9d5e-1f0d2b7a9e01" };
    const a = await (await voiceCheck(post("/api/preview/voice-check", ask, key))).json();
    const b = await (await voiceCheck(post("/api/preview/voice-check", ask, key))).json();
    expect(b.ref).toBe(a.ref);
    expect(calls.subscribe).toHaveLength(1);
  });

  it("counts listens, changes and confirmations once per preview, with the time to confirm, never the name", async () => {
    await voiceCheck(post("/api/preview/voice-check", ask));
    await voiceCheck(post("/api/preview/voice-check", { ...ask, saying: "zor-BAH", again: true }));
    await voiceCheck(post("/api/preview/voice-check", { ...ask, saying: "zor-BAH-lee", again: true }));
    expect((await events(post("/api/events", { event: "name_confirmed", ms: 42_000 }))).status).toBe(204);
    expect((await events(post("/api/events", { event: "name_confirmed", ms: 1_000 }))).status).toBe(204); // counted once
    expect((await events(post("/api/events", { event: "name_confirmed", ms: "soon" }))).status).toBe(204);
    const r = await dayReport(today(), "test");
    expect(r.names).toEqual({ heard: 1, changed: 1, changes: 2, confirmed: 1, avgConfirmSeconds: 42 });
    expect(r.costCents.voicecheck).toBe(6);
    // Another preview confirming without a time still counts, but not in the average.
    await events(post("/api/events", { event: "name_confirmed" }, { "x-draft": "fedcba9876543210fedc" }));
    expect((await dayReport(today(), "test")).names).toMatchObject({ confirmed: 2, avgConfirmSeconds: 42 });
  });
});

describe("the order desk's name fixes (task 12)", () => {
  it("asks why for every redo, and takes a new spelling of the name", async () => {
    vi.stubEnv("STUDIO_KEY", "k-123");
    const { studioToken } = await import("@/lib/studio");
    const orders = await import("@/lib/orders");
    const { startProduction } = await import("@/lib/production");
    const { POST: desk } = await import("@/app/api/studio/orders/route");
    const { id } = await orders.orderForDraft(
      DRAFT,
      {
        story: "ocean-quest", // has its soundtrack pinned (production needs one)
        offer: "single",
        childName: "Zorbalina",
        age: 3,
        relationship: "Dad",
        look: "toon",
        email: "parent@site.test",
        photoRefs: ["https://v3.fal.media/files/p.jpg"],
        avatarRef: "https://v3.fal.media/files/a.jpg",
        sceneRefs: (await import("@/lib/stories")).getStory("ocean-quest")!.scenes.map((_, i) => `https://v3.fal.media/files/s${i}.jpg`),
      },
      "v1",
    );
    await orders.transition(id, ["checkout"], "paid", "test");
    expect((await startProduction(id)).ok).toBe(true);
    const cookie = `tmm_studio=${studioToken("k-123")}`;
    const act = (body: Record<string, unknown>) => desk(post("/api/studio/orders", { id, ...body }, { cookie }));
    const shot = (await orders.getOrder(id))!.production!.shots[0].key;
    const noReason = await act({ action: "redo", shot, what: "clip" });
    expect(noReason.status).toBe(400);
    expect((await noReason.json()).error).toMatch(/name, face, story, sound, other/);
    expect((await act({ action: "redo", shot, what: "clip", reason: "face" })).status).toBe(200);
    expect((await act({ action: "saying", saying: "ZOR<b>" })).status).toBe(409);
    const ok = await act({ action: "saying", saying: "ZOR-ba-lee-na" });
    expect(ok.status).toBe(200);
    const o = (await orders.getOrder(id))!;
    expect(o.fixes!.map((f) => f.reason)).toEqual(["face", "name"]);
    expect(o.nameCheck).toMatchObject({ saying: "ZOR-ba-lee-na", dedication: "", changedByTeam: 1 }); // an order from before task 12
    const r = await dayReport(today(), "test");
    expect(r.fixes).toMatchObject({ total: 2, byReason: { face: 1, name: 1 } });
  });
});
