import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayReport } from "@/lib/analytics";
import { type Kv, MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, orderForDraft, transition } from "@/lib/orders";
import { COST, type JobKind, type MediaInfo, type Provider, SHOT_MS, advance, resume, startProduction } from "@/lib/production";
import { getStory } from "@/lib/stories";

// Audit check Q08 (load), the part that runs on stubs: 1, 5 and 20 paid orders produced at the same time.
// Every order is worked on by many workers at once, as in real life: the daily cron, the order desk, and one
// provider webhook per finished job (they all call advance()). The store and the provider answer with random
// delays, so the workers' reads and writes interleave. Some jobs fail and are retried, some submissions are cut
// off, and the provider is sometimes unreachable. Measured per run: worker passes until every order is ready for
// review (queue time), worker errors, provider errors, and repeat spend (anything submitted more often than the
// failures explain). A real batch on fal is a separate, owner-approved step (TASKS.md, Q08).

const story = getStory("ocean-quest")!;
const S = story.scenes.length;
const JOBS = 2 * S + 1; // a clip and a line per scene, then the master
const GOOD: MediaInfo = { container: "mp4", codec: "h264", duration: (S * SHOT_MS) / 1000, width: 1472, height: 624, fps: 24, audioCodec: "aac" };
const T0 = Date.UTC(2026, 0, 5, 12);
const ROUND_MS = 6 * 60_000; // longer than the longest retry delay and the lost-claim timeout
const DAY = new Date(T0).toISOString().slice(0, 10);

const content = (i: number): OrderContent => ({
  story: "ocean-quest",
  offer: "single",
  childName: `Kid${i}`,
  age: 3,
  relationship: "Mom",
  look: "toon",
  email: `parent${i}@site.test`,
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: story.scenes.map((_, j) => `https://v3.fal.media/files/o${i}-s${j}.jpg`),
});

/** A small seeded random generator, so a failing run can be repeated. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The store with a network in between: every call waits a little before and after it reaches the store. */
function slow(inner: Kv, rnd: () => number): Kv {
  const hop = () => pause(Math.floor(rnd() * 3));
  const via =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>) =>
    async (...a: A) => {
      await hop();
      const r = await f(...a);
      await hop();
      return r;
    };
  return {
    shared: true,
    get: via((k: string) => inner.get(k)),
    set: via((k: string, v: string, o?: { ttlSeconds?: number; onlyIfAbsent?: boolean }) => inner.set(k, v, o)),
    del: via((k: string) => inner.del(k)),
    cas: via((k: string, e: string | null, n: string) => inner.cas(k, e, n)),
    incrBy: via((k: string, by: number, ttl: number) => inner.incrBy(k, by, ttl)),
    apply: via((steps: Parameters<Kv["apply"]>[0]) => inner.apply(steps)),
  };
}

type Job = { kind: JobKind; order: string; state: "pending" | "done" | "failed" | "lost" };

/**
 * A fake provider under load: slow answers, every 9th job fails (temporarily), every 11th submission is cut off
 * after the provider took it (so it is charged and retried), and every 13th status check can't reach it.
 */
function provider(rnd: () => number) {
  const jobs = new Map<string, Job>();
  const stats = { submitted: 0, cutOff: 0, failed: 0, unreachable: 0 };
  let n = 0;
  let checks = 0;
  const wait = () => pause(Math.floor(rnd() * 4));
  const p: Provider = {
    submit: vi.fn(async (kind: JobKind, _input: Record<string, unknown>, meta: { order: string }) => {
      await wait();
      const id = `req-${++n}`;
      jobs.set(id, { kind, order: meta.order, state: "pending" });
      stats.submitted++;
      if (n % 11 === 0) {
        stats.cutOff++;
        jobs.get(id)!.state = "lost"; // runs at the provider, but we never learn its id
        throw new Error("socket hang up"); // no status: it may be running, so it counts as spent
      }
      return id;
    }),
    check: vi.fn(async (_kind: JobKind, id: string) => {
      await wait();
      if (++checks % 13 === 0) {
        stats.unreachable++;
        throw new Error("ECONNRESET");
      }
      const j = jobs.get(id)!;
      if (j.state === "pending") return { state: "pending" as const };
      if (j.state === "failed" || j.state === "lost") return { state: "failed" as const, error: "worker crashed", transient: true };
      return { state: "done" as const, url: `https://v3.fal.media/files/${id}.${j.kind === "line" ? "mp3" : "mp4"}` };
    }),
    keep: vi.fn(async (_o: string, name: string, url: string) => {
      await wait();
      return `${url}#${name}`;
    }),
    discard: vi.fn(async () => undefined),
    url: vi.fn(async (ref: string) => ref),
    music: async (u) => u,
    inspect: vi.fn(async () => GOOD),
  };
  /** Finishes every pending job; returns how many finished per order (one webhook each). */
  const finishAll = () => {
    const hooks = new Map<string, number>();
    let i = 0;
    for (const j of jobs.values()) {
      if (j.state !== "pending") continue;
      j.state = ++i % 9 === 0 ? "failed" : "done";
      if (j.state === "failed") stats.failed++;
      hooks.set(j.order, (hooks.get(j.order) ?? 0) + 1);
    }
    return hooks;
  };
  return { p, jobs, stats, finishAll };
}

async function run(orders: number, seed: number, crowd = 2) {
  const rnd = random(seed);
  setKvForTests(slow(new MemoryKv(), rnd));
  const ids: string[] = [];
  for (let i = 0; i < orders; i++) {
    const draft = (seed * 1000 + i).toString(16).padStart(20, "0");
    const { id } = await orderForDraft(draft, content(i), "v1", new Date(T0));
    await transition(id, ["checkout"], "paid", "load test");
    expect(await startProduction(id)).toEqual({ ok: true });
    ids.push(id);
  }
  const f = provider(rnd);
  const workerErrors: string[] = [];
  let passes = 0;
  let manual = 0;
  let rounds = 0;
  let hooks = new Map<string, number>();
  const started = Date.now();
  for (; rounds < 15; rounds++) {
    const now = T0 + rounds * ROUND_MS;
    // Every order at once: the cron, the order desk, and one webhook per job that finished since the last round.
    const work = ids.flatMap((id) => Array.from({ length: crowd + (hooks.get(id) ?? 0) }, () => id));
    passes += work.length;
    const results = await Promise.allSettled(work.map((id) => advance(id, f.p, now)));
    for (const r of results) if (r.status === "rejected") workerErrors.push(String((r.reason as Error).message));
    const orders = await Promise.all(ids.map((id) => getOrder(id)));
    if (orders.every((o) => o!.status === "review")) break;
    // A job that failed three times waits for a person: the team presses Resume on the order desk.
    for (const o of orders) if (o!.production!.shots.some((x) => x.clip.status === "manual" || x.line.status === "manual") || o!.production!.master.status === "manual") {
      manual++;
      await resume(o!.id);
    }
    hooks = f.finishAll();
  }
  const wallMs = Date.now() - started;

  // Every job the provider took must be on record in its order (nothing runs unrecorded, nothing is paid twice).
  const recorded = new Set<string>();
  let costCents = 0;
  let failures = 0;
  let runCents = 0;
  const final = await Promise.all(ids.map((id) => getOrder(id)));
  for (const o of final) {
    const p = o!.production!;
    costCents += p.costCents;
    for (const r of p.runs) {
      runCents += r.cents;
      if (r.requestId && r.outcome === "submitted") recorded.add(r.requestId);
      if (r.outcome === "failed") failures++; // a failed job, or a cut-off submission (charged, then retried)
    }
  }
  const submittedIds = [...f.jobs.keys()];
  const cutOffIds = submittedIds.filter((id) => Number(id.slice(4)) % 11 === 0);
  const unrecorded = submittedIds.filter((id) => !recorded.has(id) && !cutOffIds.includes(id));
  const repeatSpend = f.stats.submitted - orders * JOBS - failures;
  const report = await dayReport(DAY, "test");
  return { final, manual, rounds: rounds + 1, passes, wallMs, workerErrors, stats: f.stats, failures, unrecorded, repeatSpend, costCents, runCents, counted: report.costCents.production };
}

beforeEach(() => vi.stubEnv("PRODUCTION_CAP_USD", "50"));
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
});

describe("Q08 load on stubs: many orders and workers at once", () => {
  it.each([1, 5, 20])("%i order(s): all reach review, no worker errors, no repeat spend", async (n) => {
    const r = await run(n, 7 + n);
    expect(r.final.map((o) => o!.status)).toEqual(Array(n).fill("review"));
    expect(r.workerErrors).toEqual([]);
    // Only failures are submitted again: no job is paid twice, and nothing the provider took is lost.
    expect(r.repeatSpend).toBe(0);
    expect(r.unrecorded).toEqual([]);
    expect(r.failures).toBe(r.stats.failed + r.stats.cutOff);
    // Our cost record matches the submissions, and the shared spend counter matches the orders.
    expect(r.costCents).toBe(r.runCents);
    expect(r.costCents).toBeGreaterThanOrEqual(n * (S * (COST.clip + COST.line) + COST.master));
    expect(r.counted).toBe(r.costCents);
    console.info(
      `Q08 ${n} order(s): ${r.rounds} rounds, ${r.passes} worker passes, ${r.stats.submitted} submissions ` +
        `(${r.failures} retried: ${r.stats.failed} failed jobs, ${r.stats.cutOff} cut off), ${r.stats.unreachable} unreachable checks, ${r.manual} resumed by a person, ` +
        `repeat spend 0, ${r.wallMs} ms`,
    );
  }, 60_000);

  it("a webhook storm (40 workers on each of 5 orders) still pays for every job once and loses none", async () => {
    // Before the fix, 8 compare-and-set tries without a pause ran out, and a job the provider had taken was
    // recorded as a failed submission: it ran unrecorded and was paid for again (audit Q08).
    const r = await run(5, 99, 40);
    expect(r.final.map((o) => o!.status)).toEqual(Array(5).fill("review"));
    expect(r.repeatSpend).toBe(0);
    expect(r.unrecorded).toEqual([]);
    expect(r.counted).toBe(r.costCents);
    console.info(`Q08 storm: ${r.rounds} rounds, ${r.passes} worker passes, ${r.stats.submitted} submissions, ${r.workerErrors.length} worker errors, repeat spend 0, ${r.wallMs} ms`);
  }, 120_000);
});
