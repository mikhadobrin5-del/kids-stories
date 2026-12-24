import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayReport } from "@/lib/analytics";
import { deliverMovie } from "@/lib/delivery";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type NameCheck, type OrderContent, getOrder, orderForDraft, transition, updateOrder } from "@/lib/orders";
import {
  type JobKind,
  type MediaInfo,
  OUTRO_KEY,
  type Provider,
  SHOT_MS,
  advance,
  approve,
  changeSaying,
  composeTracks,
  filmCaptions,
  qcVerdict,
  redo,
  startProduction,
} from "@/lib/production";
import { getStory } from "@/lib/stories";

// Task 12: the name the family heard before paying is the one the movie says, and the movie ends with the
// dedication they confirmed (that very recording, when the voice and language match).

const story = getStory("ocean-quest")!;
const N = story.scenes.length;
const DEDICATION = "This movie is for Zorbalina, with love from Dad.";
const RECORDING = "https://v3.fal.media/files/dedication.mp3";
const nameCheck: NameCheck = {
  saying: "ZOR-ba-lee-na",
  dedication: DEDICATION,
  recordingRef: RECORDING,
  voice: "George",
  lang: "en",
  heardAt: "2026-12-14T07:00:00.000Z",
  confirmedAt: "2026-12-14T07:01:00.000Z",
};
const content: OrderContent = {
  story: "ocean-quest",
  offer: "single",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: story.scenes.map((_, i) => `https://v3.fal.media/files/s${i}.jpg`),
  nameCheck,
};

function fake() {
  let n = 0;
  const jobs = new Map<string, { kind: JobKind; input: Record<string, unknown>; state: "pending" | "done" }>();
  const provider: Provider = {
    submit: vi.fn(async (kind: JobKind, input: Record<string, unknown>) => {
      const id = `req-${++n}`;
      jobs.set(id, { kind, input, state: "pending" });
      return id;
    }),
    check: vi.fn(async (_k: JobKind, id: string) => {
      const j = jobs.get(id)!;
      return j.state === "pending" ? { state: "pending" as const } : { state: "done" as const, url: `https://v3.fal.media/files/out-${id}.${j.kind === "line" ? "mp3" : j.kind === "still" ? "jpg" : "mp4"}` };
    }),
    keep: vi.fn(async (_o: string, name: string, url: string) => `${url}#${name}`),
    discard: vi.fn(async () => undefined),
    url: vi.fn(async (ref: string) => ref),
    music: async (u) => u,
    inspect: vi.fn(async (): Promise<MediaInfo> => ({ container: "mp4", codec: "h264", duration: (N * SHOT_MS + 5_000) / 1000, width: 1472, height: 624, fps: 24, audioCodec: "aac" })),
  };
  const finish = () => {
    for (const j of jobs.values()) j.state = "done";
  };
  const submitted = (kind: JobKind) => [...jobs.values()].filter((j) => j.kind === kind).map((j) => j.input);
  return { provider, finish, submitted };
}

let orderId = "";
async function paidOrder(c: OrderContent = content) {
  orderId = (await orderForDraft(`0123456789abcdef${Math.random().toString(16).slice(2, 10)}`, c, "v1")).id;
  await transition(orderId, ["checkout"], "paid", "test");
  return orderId;
}
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  await paidOrder();
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
});
const prod = async () => (await getOrder(orderId))!.production!;
const today = () => new Date().toISOString().slice(0, 10);

describe("the name and the dedication in the movie (task 12)", () => {
  it("ends with the recording the family heard, and the narrator says the name their way on every line", async () => {
    const f = fake();
    expect(await startProduction(orderId)).toEqual({ ok: true });
    const p = await prod();
    expect(p.shots.map((s) => s.key)).toEqual([...story.scenes.map((s) => s.key), OUTRO_KEY]);
    const outro = p.shots[N];
    expect(outro).toMatchObject({ outro: true, from: story.scenes[N - 1].key, still: content.sceneRefs[N - 1], text: DEDICATION, ms: 5_000 });
    expect(outro.spoken).toBe("This movie is for ZOR-ba-lee-na, with love from Dad.");
    expect(outro.line).toMatchObject({ status: "done", ref: RECORDING }); // nothing to record: the family's own
    expect((await getOrder(orderId))!.history.at(-1)!.note).toContain("ends with the dedication the family heard");

    await advance(orderId, f.provider);
    // Captions keep the name as typed; the narrator gets the spelling for the ear, neighbours too.
    const lines = f.submitted("line");
    expect(lines).toHaveLength(N);
    const named = p.shots.slice(0, N).filter((s) => s.text.includes("Zorbalina")).length;
    expect(named).toBeGreaterThan(1);
    expect(lines.filter((l) => String(l.text).includes("ZOR-ba-lee-na"))).toHaveLength(named);
    for (const l of lines) expect(String(l.text)).not.toContain("Zorbalina");
    expect(lines[N - 1].next_text).toBe(outro.spoken);
    expect(p.shots[0].text).toContain("Zorbalina");
    // The outro: a calm 5-second clip of the last scene (half the price of a 10-second one).
    const clips = f.submitted("clip");
    expect(clips).toHaveLength(N + 1);
    expect(clips[N]).toMatchObject({ image_url: content.sceneRefs[N - 1], duration: "5" });
    expect(String(clips[N].prompt)).toMatch(/pull-back.*calm/);
    expect(clips[0].duration).toBe("10");
    expect((await prod()).costCents).toBe(N * (42 + 2) + 21);

    f.finish();
    await advance(orderId, f.provider);
    const master = f.submitted("master")[0] as ReturnType<typeof composeTracks>;
    const [picture, narration, music] = master.tracks;
    expect(picture.keyframes.at(-1)).toMatchObject({ timestamp: N * SHOT_MS, duration: 5_000 });
    expect(narration.keyframes.at(-1)).toMatchObject({ url: RECORDING, timestamp: N * SHOT_MS + 500, duration: 4_500 });
    expect(music.keyframes[0].duration).toBe(N * SHOT_MS + 5_000);
    f.finish();
    await advance(orderId, f.provider);
    expect((await prod()).qc).toEqual({ ok: true, notes: [] }); // the length counts the shorter outro
  });

  it("reads the dedication again when the movie's voice or language is not the one the family heard", async () => {
    expect(await startProduction(orderId, { voice: "Matilda" })).toEqual({ ok: true });
    const outro = (await prod()).shots[N];
    expect(outro.line.status).toBe("todo");
    const f = fake();
    await advance(orderId, f.provider);
    expect(f.submitted("line").at(-1)).toMatchObject({ text: outro.spoken, voice: "Matilda" });
    expect((await getOrder(orderId))!.history.find((h) => h.note.startsWith("production started"))!.note).toContain("read again in this voice");
  });

  it("gives a long dedication a 10-second outro, and an order without a name check none", async () => {
    const long = "This movie is for Zorbalina, with all our love from Grandma and Grandpa!";
    await paidOrder({ ...content, nameCheck: { ...nameCheck, dedication: long } });
    await startProduction(orderId);
    expect((await prod()).shots[N]).toMatchObject({ ms: SHOT_MS });
    await paidOrder({ ...content, nameCheck: undefined });
    await startProduction(orderId);
    const p = await prod();
    expect(p.shots).toHaveLength(N);
    expect(p.shots.every((s) => s.spoken === undefined)).toBe(true);
  });

  it("animates the last scene once it is painted, when the preview had no picture for it", async () => {
    await paidOrder({ ...content, sceneRefs: content.sceneRefs.map((r, i) => (i === N - 1 ? "" : r)) });
    await startProduction(orderId);
    const f = fake();
    await advance(orderId, f.provider);
    expect(f.submitted("clip")).toHaveLength(N - 1); // the last scene and the outro wait for the painting
    f.finish();
    await advance(orderId, f.provider);
    const p = await prod();
    expect(p.shots[N].still).toBe(p.shots[N - 1].still);
    expect(p.shots[N].still).toMatch(/still-/);
    expect(f.submitted("clip").at(-1)).toMatchObject({ image_url: p.shots[N - 1].still, duration: "5" });
  });

  it("a new spelling from the team reads every line with the name again and counts a name fix until delivery", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    await approve(orderId);
    expect((await deliverMovie(orderId)).ok).toBe(true);

    expect((await changeSaying(orderId, "Zor<b>")).ok).toBe(false);
    expect((await changeSaying(orderId, "ZOR-ba-lee-na")).error).toMatch(/already/);
    const r = await changeSaying(orderId, "zor-BAH-lee-nah");
    expect(r).toMatchObject({ ok: true });
    const o = (await getOrder(orderId))!;
    const withName = o.production!.shots.filter((s) => s.text.includes("Zorbalina"));
    expect(r.lines).toBe(withName.length);
    for (const s of withName) expect(s).toMatchObject({ spoken: expect.stringContaining("zor-BAH-lee-nah"), line: { status: "todo", version: 2 } });
    expect(o.production!.shots[N].line.ref).toBe(""); // the family's recording is replaced by the new reading
    expect(o.status).toBe("rendering");
    expect(o.nameCheck).toMatchObject({ saying: "zor-BAH-lee-nah", changedByTeam: 1 });
    expect(o.history.at(-1)!.note).not.toContain("zor-BAH"); // history survives an erase: no spelling in it
    expect(o.fixes).toEqual([expect.objectContaining({ reason: "name", what: ["spelling"], afterDelivery: true, deliveredAt: null })]);

    // A redo for the same reason before delivery joins the same fix; another reason is another fix.
    expect(await redo(orderId, OUTRO_KEY, "clip", "", "name")).toBe(true);
    expect(await redo(orderId, story.scenes[0].key, "clip", "eyes", "face")).toBe(true);
    let fixes = (await getOrder(orderId))!.fixes!;
    expect(fixes.map((x) => [x.reason, x.what])).toEqual([
      ["name", ["spelling", `clip ${OUTRO_KEY}`]],
      ["face", [`clip ${story.scenes[0].key}`]],
    ]);

    await advance(orderId, f.provider);
    const lines = f.submitted("line");
    expect(lines.at(-1)).toMatchObject({ text: "This movie is for zor-BAH-lee-nah, with love from Dad.", voice: "George" });
    f.finish();
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    await approve(orderId);
    expect((await deliverMovie(orderId)).ok).toBe(true);
    fixes = (await getOrder(orderId))!.fixes!;
    expect(fixes.every((x) => x.deliveredAt)).toBe(true);

    const report = await dayReport(today(), "test");
    expect(report.fixes.byReason).toMatchObject({ name: 1, face: 1, story: 0 });
    expect(report.fixes).toMatchObject({ total: 2, delivered: 2 });
    expect(report.fixes.avgHours).toBe(0);
    // Delivering again counts nothing twice.
    expect((await deliverMovie(orderId)).ok).toBe(true);
    expect((await dayReport(today(), "test")).fixes.delivered).toBe(2);
  });

  it("a spelling that makes the dedication too long for 5 seconds makes the outro clip again at 10 (task 12)", async () => {
    await paidOrder({ ...content, nameCheck: { ...nameCheck, dedication: "For Zorbalina, with all our love from Grandma!" } });
    await startProduction(orderId);
    expect((await prod()).shots[N]).toMatchObject({ ms: 5_000, clip: { version: 1 } });
    expect((await changeSaying(orderId, "zor-bah-LEE-nah-bah-LEE")).ok).toBe(true);
    expect((await prod()).shots[N]).toMatchObject({ ms: SHOT_MS, clip: { version: 2, status: "todo" }, line: { version: 2 } });
    const f = fake();
    await advance(orderId, f.provider);
    expect(f.submitted("clip").at(-1)).toMatchObject({ duration: "10" });
  });

  it("a redo without a reason is not a fix (older callers), and an erase scrubs the name's spelling", async () => {
    await startProduction(orderId);
    expect(await redo(orderId, story.scenes[0].key, "line")).toBe(true);
    expect((await getOrder(orderId))!.fixes).toBeUndefined();
    const { eraseOrder } = await import("@/lib/privacy");
    await eraseOrder(orderId, "test");
    const o = (await getOrder(orderId))!;
    expect(o.nameCheck).toBeNull();
    expect(JSON.stringify(o)).not.toMatch(/ZOR-ba|Zorbalina|with love/);
  });
});

describe("timing with an outro (task 12)", () => {
  it("places shots of different lengths back to back, with captions and QC to match", () => {
    const ms = [SHOT_MS, SHOT_MS, 5_000];
    const t = composeTracks(["a", "b", "c"], ["x", "y", "z"], "m", ms);
    expect(t.tracks[0].keyframes.map((k) => [k.timestamp, k.duration])).toEqual([
      [0, 10_000],
      [10_000, 10_000],
      [20_000, 5_000],
    ]);
    expect(t.tracks[1].keyframes[2]).toMatchObject({ timestamp: 20_500, duration: 4_500 });
    expect(t.tracks[2].keyframes[0].duration).toBe(25_000);
    expect(filmCaptions(["one", "two", "end"], ms)).toContain("00:00:20.500 --> 00:00:24.750\nend");
    const info: MediaInfo = { container: "mp4", codec: "h264", duration: 25, width: 1472, height: 624, fps: 24, audioCodec: "aac" };
    expect(qcVerdict(info, ms).ok).toBe(true);
    expect(qcVerdict(info, 3).notes[0]).toMatch(/expected about 30 s/);
    // Without lengths, every shot is 10 seconds as before.
    expect(composeTracks(["a", "b"], ["x", "y"], null).tracks[0].keyframes[1].timestamp).toBe(10_000);
  });

  it("an order made before task 12 keeps working with updateOrder (no nameCheck field)", async () => {
    await updateOrder(orderId, (o) => ({ ...o, nameCheck: undefined }));
    expect((await startProduction(orderId)).ok).toBe(true);
    expect((await prod()).shots).toHaveLength(N);
  });
});
