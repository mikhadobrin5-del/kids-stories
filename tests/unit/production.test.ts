import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, orderForDraft, transition, updateOrder } from "@/lib/orders";
import {
  CLAIM_TIMEOUT_MS,
  type JobKind,
  type MediaInfo,
  type Provider,
  RETRY_DELAY_MS,
  SHOT_MS,
  advance,
  approve,
  composeTracks,
  qcVerdict,
  redo,
  resume,
  startProduction,
} from "@/lib/production";
import { getStory } from "@/lib/stories";

const story = getStory("ocean-quest")!;
const N = story.scenes.length;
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
};

const GOOD: MediaInfo = { container: "mp4", codec: "h264", duration: (N * SHOT_MS) / 1000, width: 1472, height: 624, fps: 24, audioCodec: "aac" };

/** A fake fal: jobs finish when told to; every call is recorded. */
function fake(prefix = "req") {
  let n = 0;
  const jobs = new Map<string, { kind: JobKind; input: Record<string, unknown>; state: "pending" | "done" | "failed"; transient: boolean }>();
  const submitError: { next: (Error & { status?: number }) | null } = { next: null };
  const provider: Provider = {
    submit: vi.fn(async (kind: JobKind, input: Record<string, unknown>) => {
      if (submitError.next) {
        const e = submitError.next;
        submitError.next = null;
        throw e;
      }
      const id = `${prefix}-${++n}`;
      jobs.set(id, { kind, input, state: "pending", transient: true });
      return id;
    }),
    check: vi.fn(async (_kind: JobKind, id: string) => {
      const j = jobs.get(id)!;
      if (j.state === "pending") return { state: "pending" as const };
      if (j.state === "failed") return { state: "failed" as const, error: "boom", transient: j.transient };
      return { state: "done" as const, url: `https://v3.fal.media/files/out-${id}.${j.kind === "line" ? "mp3" : "mp4"}` };
    }),
    keep: vi.fn(async (_o: string, name: string, url: string) => `${url}#${name}`),
    discard: vi.fn(async () => undefined),
    url: vi.fn(async (ref: string) => ref),
    music: async (u) => u,
    inspect: vi.fn(async () => GOOD),
  };
  const finish = (kind?: JobKind, state: "done" | "failed" = "done", transient = true) => {
    for (const j of jobs.values()) if (j.state === "pending" && (!kind || j.kind === kind)) Object.assign(j, { state, transient });
  };
  return { provider, jobs, finish, submitError };
}

let orderId = "";
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  orderId = (await orderForDraft("0123456789abcdef0123", content, "v1")).id;
  await transition(orderId, ["checkout"], "paid", "test");
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
});

const prod = async () => (await getOrder(orderId))!.production!;
const status = async () => (await getOrder(orderId))!.status;

describe("production queue (task 05)", () => {
  it("starts only for a paid order, with one shot per approved scene", async () => {
    const { id: other } = await orderForDraft("fedcba9876543210fedc", content, "v1");
    expect((await startProduction(other)).ok).toBe(false); // not paid
    expect(await startProduction(orderId)).toEqual({ ok: true });
    expect(await status()).toBe("queued");
    const p = await prod();
    expect(p.shots.map((s) => s.key)).toEqual(story.scenes.map((s) => s.key));
    expect(p.shots[0].text).toContain("Zorbalina");
    expect((await startProduction(orderId)).ok).toBe(false); // never twice
  });

  it("runs a whole movie: clips and lines, then the master, then QC, then the team approves", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    expect(await status()).toBe("rendering");
    expect(f.provider.submit).toHaveBeenCalledTimes(2 * N); // the master waits for every shot
    expect((await prod()).costCents).toBe(N * (42 + 2));

    f.finish();
    await advance(orderId, f.provider); // collects all, then submits the master
    let p = await prod();
    expect(p.shots.every((s) => s.clip.status === "done" && s.line.status === "done")).toBe(true);
    expect(p.master.status).toBe("running");
    const master = [...f.jobs.values()].find((j) => j.kind === "master")!;
    expect((master.input.tracks as { id: string }[]).map((t) => t.id)).toEqual(story.music?.url ? ["picture", "narration", "music"] : ["picture", "narration"]);

    f.finish();
    await advance(orderId, f.provider);
    p = await prod();
    expect(await status()).toBe("review");
    expect(p.master.ref).toContain("master-v1");
    expect(p.qc).toEqual({ ok: true, notes: [] });
    expect(p.costCents).toBe(N * 44 + 5);
    expect(p.runs.filter((r) => r.outcome === "submitted")).toHaveLength(2 * N + 1);

    expect(await approve(orderId)).toBe(true);
    expect(await status()).toBe("ready");
  });

  it("parallel workers submit every job once", async () => {
    const f = fake();
    await startProduction(orderId);
    await Promise.all([1, 2, 3, 4].map(() => advance(orderId, f.provider)));
    expect(f.provider.submit).toHaveBeenCalledTimes(2 * N);
    expect((await prod()).costCents).toBe(N * 44);
  });

  it("retries a temporary failure twice with a growing delay, then waits for a person", async () => {
    const f = fake();
    await startProduction(orderId);
    const t0 = 1_000_000;
    await advance(orderId, f.provider, t0);
    f.finish("line");
    f.finish("clip", "failed", true);
    await advance(orderId, f.provider, t0 + 1);
    let clip = (await prod()).shots[0].clip;
    expect(clip).toMatchObject({ status: "retry", attempts: 1, error: "boom" });

    await advance(orderId, f.provider, t0 + 2); // too early: nothing is submitted again
    expect(f.provider.submit).toHaveBeenCalledTimes(2 * N);

    await advance(orderId, f.provider, t0 + 1 + RETRY_DELAY_MS[0]);
    clip = (await prod()).shots[0].clip;
    expect(clip).toMatchObject({ status: "running", attempts: 2 });
    f.finish("clip", "failed", true);
    await advance(orderId, f.provider, t0 + 2 + RETRY_DELAY_MS[0]);
    await advance(orderId, f.provider, t0 + 3 + RETRY_DELAY_MS[0] + RETRY_DELAY_MS[1]);
    f.finish("clip", "failed", true);
    await advance(orderId, f.provider, t0 + 4 + RETRY_DELAY_MS[0] + RETRY_DELAY_MS[1]);
    clip = (await prod()).shots[0].clip;
    expect(clip).toMatchObject({ status: "manual", attempts: 3 });
    // A person looks, then lets it run again.
    expect(await resume(orderId)).toBe(true);
    expect((await prod()).shots[0].clip).toMatchObject({ status: "todo", attempts: 0 });
  });

  it("a refused request (e.g. moderation) waits for a person at once and is not charged", async () => {
    const f = fake();
    await startProduction(orderId);
    f.submitError.next = Object.assign(new Error("422 content policy"), { status: 422 });
    await advance(orderId, f.provider);
    const p = await prod();
    expect(p.shots[0].clip).toMatchObject({ status: "manual", error: "422 content policy" });
    expect(p.costCents).toBe(N * 44 - 42);
    expect(p.runs.find((r) => r.outcome === "not_submitted")).toMatchObject({ cents: 0 });
  });

  it("redoes one broken shot as a new version, without a new purchase, and recomposes", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    expect(await status()).toBe("review");
    const key = story.scenes[1].key;
    const before = (await getOrder(orderId))!;

    expect(await redo(orderId, key, "clip", "face drifted")).toBe(true);
    expect(await status()).toBe("rendering");
    let p = await prod();
    expect(p.shots[1].clip).toMatchObject({ status: "todo", version: 2 });
    expect(p.master).toMatchObject({ status: "todo", version: 2 });

    await advance(orderId, f.provider); // only the redone clip is submitted
    expect(f.provider.submit).toHaveBeenCalledTimes(2 * N + 2);
    f.finish();
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider);
    p = await prod();
    expect(await status()).toBe("review");
    expect(p.shots[1].clip.ref).toContain(`clip-${key}-v2`);
    expect(p.master.ref).toContain("master-v2");
    expect(p.costCents).toBe(N * 44 + 5 + 42 + 5);
    const after = (await getOrder(orderId))!;
    expect(after.amountCents).toBe(before.amountCents);
    expect(after.stripe).toEqual(before.stripe);
  });

  it("a result for an old version is ignored", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    const key = story.scenes[0].key;
    await redo(orderId, key, "clip");
    f.finish(); // the old version's clip finishes now
    await advance(orderId, f.provider);
    const clip = (await prod()).shots[0].clip;
    expect(clip.version).toBe(2);
    expect(clip.ref).toBe("");
  });

  it("stops at the per-order cost cap and waits for a person", async () => {
    vi.stubEnv("PRODUCTION_CAP_USD", "1");
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    const p = await prod();
    expect(p.costCents).toBeLessThanOrEqual(100);
    expect(p.shots.some((s) => s.clip.status === "manual" && /cost cap/.test(s.clip.error))).toBe(true);
  });

  it("a claim whose submission was never recorded is retried after a timeout", async () => {
    await startProduction(orderId);
    const t0 = 5_000_000;
    await updateOrder(orderId, (o) => {
      Object.assign(o.production!.shots[0].clip, { status: "running", requestId: "", at: t0, attempts: 1 });
      return o;
    });
    const f = fake();
    await advance(orderId, f.provider, t0 + CLAIM_TIMEOUT_MS + 1);
    expect((await prod()).shots[0].clip).toMatchObject({ status: "retry", error: "submission was not recorded" });
  });

  it("a job the provider took is adopted from the note aside when recording it on the order was lost (audit Q08)", async () => {
    const f = fake();
    await startProduction(orderId);
    // A worker submitted clip 0, wrote its id aside, and lost the race to record it on the order.
    const t0 = Date.now();
    await updateOrder(orderId, (o) => {
      Object.assign(o.production!.shots[0].clip, { status: "running", requestId: "", claim: "claim-1", attempts: 1, at: t0 });
      return o;
    });
    await kv().set(`prod-req:${orderId}:claim-1`, "req-taken", { ttlSeconds: 60 });
    await advance(orderId, f.provider, t0 + CLAIM_TIMEOUT_MS + 1);
    const p = await prod();
    expect(p.shots[0].clip).toMatchObject({ status: "running", requestId: "req-taken", attempts: 1 });
    expect(p.runs.filter((r) => r.requestId === "req-taken")).toHaveLength(1);
    // Not paid for again: every other job is submitted once, this one never.
    expect(f.provider.submit).toHaveBeenCalledTimes(2 * N - 1);
  });

  it("a resumed step never adopts the job of an earlier claim (Codex review, stage 5)", async () => {
    await startProduction(orderId);
    // Clip 0 is submitted (its id written aside), its job fails for good, and a person resumes the step:
    // attempts start again from 0.
    const old = fake("old");
    await advance(orderId, old.provider);
    const oldJob = (await prod()).shots[0].clip.requestId;
    old.finish("clip", "failed", false);
    await advance(orderId, old.provider);
    expect((await prod()).shots[0].clip.status).toBe("manual");
    expect(await resume(orderId)).toBe(true);

    // Worker A claims clip 0 and is still waiting for the provider when worker B runs.
    const a = fake("a");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const submit = a.provider.submit;
    a.provider.submit = vi.fn(async (...args: Parameters<Provider["submit"]>) => {
      if (args[0] === "clip" && !(a.provider.submit as ReturnType<typeof vi.fn>).mock.calls.slice(0, -1).length) await gate;
      return submit(...args);
    });
    const first = advance(orderId, a.provider);
    await vi.waitFor(async () => expect((await prod()).shots[0].clip.status).toBe("running"));
    await advance(orderId, fake("b").provider);
    expect((await prod()).shots[0].clip.requestId).toBe("");
    release();
    await first;
    const clip = (await prod()).shots[0].clip;
    const mine = [...a.jobs.entries()].find(([, j]) => j.kind === "clip")![0];
    expect(clip).toMatchObject({ status: "running", requestId: mine, attempts: 1 });
    expect(oldJob).toMatch(/^old-/);
    expect((await prod()).runs.filter((r) => r.requestId === mine)).toHaveLength(1);
  });

  it("paints a scene the preview missed before animating it, in its own place (Codex review, stage 3)", async () => {
    const { id } = await orderForDraft("fedcba9876543210fedc", { ...content, sceneRefs: content.sceneRefs.map((r, i) => (i === 1 ? "" : r)) }, "v1");
    await transition(id, ["checkout"], "paid", "test");
    expect(await startProduction(id)).toEqual({ ok: true });
    const f = fake();
    await advance(id, f.provider);
    const sent = () => [...f.jobs.values()];
    const still = sent().find((j) => j.kind === "still")!;
    expect(still.input).toMatchObject({ aspect_ratio: "21:9", image_urls: [content.avatarRef, ...content.photoRefs] });
    expect(String(still.input.prompt)).toContain(story.scenes[1].prompt);
    // Scene 2's clip waits for its picture; every other scene starts at once.
    expect(sent().filter((j) => j.kind === "clip").map((j) => j.input.image_url)).toEqual(content.sceneRefs.filter((_, i) => i !== 1));
    f.finish("still");
    await advance(id, f.provider);
    const o = (await getOrder(id))!;
    const painted = o.production!.shots[1].still;
    expect(painted).toMatch(/#still-.+-v1$/);
    expect(o.sceneRefs[1]).toBe(painted); // same position in the order
    expect(o.production!.shots.map((s) => s.key)).toEqual(story.scenes.map((s) => s.key));
    expect(sent().filter((j) => j.kind === "clip").at(-1)!.input.image_url).toBe(painted);
    expect(o.production!.costCents).toBe(4 + N * (42 + 2));
  });

  it("needs the story's soundtrack: without it, production doesn't start (Codex review, stage 3 round 4)", async () => {
    const dino = getStory("dino-valley")!;
    const url = dino.music!.url;
    delete dino.music!.url; // as for a new story whose music isn't composed yet
    const { id } = await orderForDraft("fedcba9876543210fedc", { ...content, story: "dino-valley", sceneRefs: dino.scenes.map((_, i) => `https://v3.fal.media/files/d${i}.jpg`) }, "v1");
    await transition(id, ["checkout"], "paid", "test");
    const r = await startProduction(id).finally(() => (dino.music!.url = url));
    expect(r.ok).toBe(false);
    expect(r.error).toContain("no soundtrack yet");
  });

  it("refuses to guess when the order's scene list doesn't match the story", async () => {
    const { id } = await orderForDraft("fedcba9876543210fedc", { ...content, sceneRefs: content.sceneRefs.slice(1) }, "v1");
    await transition(id, ["checkout"], "paid", "test");
    const r = await startProduction(id);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("scene pictures");
  });

  it("a refund recorded while the master is being stored doesn't reopen the order (Codex review, stage 4)", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    f.finish();
    await advance(orderId, f.provider); // every shot done, the master submitted
    f.finish();
    vi.mocked(f.provider.keep).mockImplementationOnce(async (_o: string, name: string, url: string) => {
      await updateOrder(orderId, (o) => ({ ...o, status: "refunded" })); // the refund lands mid-store
      return `${url}#${name}`;
    });
    await advance(orderId, f.provider);
    expect(await status()).toBe("refunded");
    expect((await prod()).master).toMatchObject({ status: "done", ref: expect.stringContaining("master-v1") }); // on record for an erase
    expect(await approve(orderId)).toBe(false);
  });

  it("submits nothing more once the order is refunded mid-run (Codex review, stage 4)", async () => {
    const f = fake();
    await startProduction(orderId);
    let before = -1;
    vi.mocked(f.provider.url).mockImplementationOnce(async (ref: string) => {
      await updateOrder(orderId, (o) => ({ ...o, status: "refunded" }));
      before = vi.mocked(f.provider.submit).mock.calls.length;
      return ref;
    });
    await advance(orderId, f.provider);
    expect(before).toBeGreaterThanOrEqual(0);
    expect(vi.mocked(f.provider.submit).mock.calls.length).toBe(before);
  });

  it("an erased order is never worked on again, even with jobs in flight (task 06)", async () => {
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    const submitted = vi.mocked(f.provider.submit).mock.calls.length;
    await updateOrder(orderId, (o) => ({ ...o, erasedAt: new Date().toISOString() }));
    f.finish();
    expect(await advance(orderId, f.provider)).toEqual([]);
    expect(f.provider.check).not.toHaveBeenCalled();
    expect(f.provider.keep).not.toHaveBeenCalled(); // nothing is copied back into an erased order
    expect(vi.mocked(f.provider.submit).mock.calls.length).toBe(submitted);
  });
});

describe("master assembly and checks", () => {
  it("lays the clips back to back with each line half a second into its shot, and music under all", () => {
    const t = composeTracks(["c1", "c2"], ["l1", "l2"], "m").tracks;
    expect(t[0].keyframes).toEqual([
      { url: "c1", timestamp: 0, duration: 10_000 },
      { url: "c2", timestamp: 10_000, duration: 10_000 },
    ]);
    expect(t[1].keyframes.map((k) => k.timestamp)).toEqual([500, 10_500]);
    expect(t[2]).toEqual({ id: "music", type: "audio", keyframes: [{ url: "m", timestamp: 0, duration: 20_000 }] });
  });
  it("flags a master that would not play everywhere", () => {
    expect(qcVerdict(GOOD, N).ok).toBe(true);
    const bad = qcVerdict({ ...GOOD, codec: "hevc", audioCodec: null, duration: 12 }, N);
    expect(bad.ok).toBe(false);
    const notes = bad.notes.join(" | ");
    for (const want of ["H.264", "no audio", "length"]) expect(notes).toContain(want);
  });
});

describe("the frames test (task 11)", () => {
  it("production spend of an order counts toward its preview's test group, not toward the preview's own spend", async () => {
    const { testReport, trackSpend, funnelId } = await import("@/lib/analytics");
    vi.stubEnv("NEXT_PUBLIC_FRAMES_TEST", "on");
    await trackSpend("scenes", 8, { draftId: "0123456789abcdef0123", variant: "f3" }); // the preview joined f3
    const f = fake();
    await startProduction(orderId);
    await advance(orderId, f.provider);
    const spent = (await prod()).costCents;
    expect(spent).toBeGreaterThan(0);
    const t = await testReport("test");
    expect(t.groups.f3).toMatchObject({ previews: 1, previewCents: 8, productionCents: spent });
    expect(t.groups.f7.productionCents).toBe(0);
    expect(Number(await kv().get(`funnel:${funnelId("0123456789abcdef0123")}:cents`))).toBe(8); // the preview's own spend
  });
});
