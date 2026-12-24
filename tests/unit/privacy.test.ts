import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { B2_ENV, shared as bucket } from "../helpers/fake-b2";
import { MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { indexOrderEmail, requestOrderLinks } from "@/lib/lookup";
import { DRAFT, type OrderContent, getOrder, listOrderIds, markErasing, orderForDraft, requeueErase, transition, unmarkErasing, updateOrder } from "@/lib/orders";
import {
  deliveryLink,
  dropPreviewJob,
  eraseOrder,
  dropOrderOfDeletedPreview,
  erasePreview,
  finishPendingErasures,
  finishPreviewErasures,
  movieForToken,
  previewDeleted,
  revokeDeliveryLink,
  secureOrderFiles,
} from "@/lib/privacy";
import { type MediaInfo, type Provider, SHOT_MS, advance, approve, redo, startProduction } from "@/lib/production";
import { eraseStored } from "@/lib/storage";
import { getStory } from "@/lib/stories";
import { GET as watch } from "@/app/api/watch/route";
import { POST as erase } from "@/app/api/erase/route";
import { POST as narrate } from "@/app/api/studio/voice/route";
import { POST as submitClip } from "@/app/api/preview/clip/route";
import { studioToken } from "@/lib/studio";
import { GET as job } from "@/app/api/job/route";

vi.mock("@aws-sdk/client-s3", async () => {
  const f = await import("../helpers/fake-b2");
  return f.fakeS3Module(f.shared);
});
vi.mock("@aws-sdk/s3-request-presigner", async () => (await import("../helpers/fake-b2")).fakePresigner());
const OPEN = async (id: string): Promise<Record<string, unknown>> => ({ id, status: "open" });
const checkout = vi.hoisted(() => ({
  expire: vi.fn(async (id: string) => ({ id })),
  retrieve: vi.fn(async (id: string): Promise<Record<string, unknown>> => ({ id, status: "open" })),
  create: vi.fn(async (...args: [unknown, { idempotencyKey: string }]) => ({ id: "cs_test_replayed", args })),
}));
const intents = vi.hoisted(() => ({ status: "processing" }));
vi.mock("@/lib/stripe", () => ({ stripe: () => ({ checkout: { sessions: checkout }, paymentIntents: { retrieve: async (id: string) => ({ id, status: intents.status }) } }) }));
// A preview job at fal that has finished (the /api/job poll collects it).
// Studio narration lines (fal.subscribe): each a new job with its recording.
const voiceJobs = vi.hoisted(() => ({ n: 0, ids: [] as string[] }));
const CLIP_JOB = "0f0e0d0c-bbbb-2222-3333-444455556666";
const clipJobs = vi.hoisted(() => ({ during: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  falClient: () => ({
    subscribe: async () => {
      const requestId = `0f0e0d0c-aaaa-2222-3333-${String(++voiceJobs.n).padStart(12, "0")}`;
      voiceJobs.ids.push(requestId);
      return { requestId, data: { audio: { url: "https://v3.fal.media/files/line.mp3" } } };
    },
    queue: {
      // A picture or clip submitted to the queue (the preview routes).
      submit: async () => {
        await clipJobs.during?.();
        return { request_id: CLIP_JOB };
      },
      status: async () => ({ status: "COMPLETED" }),
      result: async () => ({ data: { images: [{ url: "https://v3.fal.media/files/out.jpg" }] } }),
    },
  }),
}));

// Task 06: one policy for a family's data. These tests run against an in-memory B2 that keeps every version,
// like the real bucket, so "deleted" means no version of the file is left anywhere in it.

const story = getStory("ocean-quest")!;
const hex = (n: number) => n.toString(16).padStart(20, "0");
const DRAFT_ID = "0123456789abcdef0123";
const photo = `photos/${hex(1)}.jpg`;
const portrait = `previews/${hex(2)}.png`;
const scenes = story.scenes.map((_, i) => `previews/${hex(10 + i)}.jpg`);
const content: OrderContent = {
  story: "ocean-quest",
  offer: "single",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon",
  email: "parent@site.test",
  photoRefs: [`b2:${photo}`],
  avatarRef: `b2:${portrait}`,
  sceneRefs: scenes.map((k) => `b2:${k}`),
};
const neighbour = `photos/${hex(99)}.jpg`; // another family's photo: never touched

let id = "";
beforeEach(async () => {
  for (const [k, v] of Object.entries(B2_ENV)) vi.stubEnv(k, v);
  setKvForTests(new MemoryKv());
  bucket.versions.length = 0;
  bucket.hooks.copy = null;
  bucket.hooks.beforeDelete = null;
  bucket.add(photo, 2); // re-uploaded once: two versions
  bucket.add(portrait);
  bucket.add(portrait, 1, true); // and a delete marker
  scenes.forEach((k) => bucket.add(k));
  bucket.add(neighbour);
  for (const f of Object.values(checkout)) f.mockClear();
  checkout.retrieve.mockImplementation(OPEN);
  id = (await orderForDraft(DRAFT_ID, content, "v1")).id;
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** A paid order taken all the way to an approved movie. */
async function readyOrder() {
  await transition(id, ["checkout"], "paid", "test");
  await secureOrderFiles(id);
  expect((await startProduction(id)).ok).toBe(true);
  const movie = `orders/${id}/movie.mp4`;
  bucket.add(movie);
  await updateOrder(id, (o) => ({
    ...o,
    status: "review",
    production: { ...o.production!, master: { ...o.production!.master, status: "done", ref: `b2:${movie}` } },
  }));
  expect(await approve(id)).toBe(true);
  return movie;
}

const watchUrl = (t: string, extra = "") => new Request(`https://site.test/api/watch?t=${t}${extra}`);

describe("an order's own files (task 06)", () => {
  it("copies the photos, portrait and scenes into the order's folder and remembers the originals", async () => {
    await transition(id, ["checkout"], "paid", "test");
    await secureOrderFiles(id);
    const o = (await getOrder(id))!;
    expect(o.photoRefs).toEqual([`b2:orders/${id}/photo-1.jpg`]);
    expect(o.avatarRef).toBe(`b2:orders/${id}/portrait.png`);
    expect(o.sceneRefs).toEqual(scenes.map((_, i) => `b2:orders/${id}/scene-${i + 1}.jpg`));
    expect(o.previewRefs).toEqual([`b2:${photo}`, `b2:${portrait}`, ...scenes.map((k) => `b2:${k}`)]);
    expect(bucket.keys()).toContain(`orders/${id}/scene-1.jpg`);
    expect(o.filesSecuredAt).toBeTruthy();
    const copies = bucket.count(`orders/${id}/`);
    await secureOrderFiles(id); // done once: nothing is copied again
    expect(bucket.count(`orders/${id}/`)).toBe(copies);
    expect((await getOrder(id))!.previewRefs).toHaveLength(2 + scenes.length);
  });

  it("keeps the name recording the family confirmed with the order, and the movie ends with that copy (task 12)", async () => {
    const recording = `previews/${hex(50)}.mp3`;
    bucket.add(recording);
    const nameCheck = { saying: "ZOR-ba", dedication: "For Zorbalina.", recordingRef: `b2:${recording}`, voice: "George", lang: "en", heardAt: "", confirmedAt: "" };
    await updateOrder(id, (o) => ({ ...o, nameCheck }));
    await transition(id, ["checkout"], "paid", "test");
    await secureOrderFiles(id);
    let o = (await getOrder(id))!;
    expect(o.nameCheck!.recordingRef).toBe(`b2:orders/${id}/dedication.mp3`);
    expect(bucket.keys()).toContain(`orders/${id}/dedication.mp3`);
    expect(o.previewRefs).toContain(`b2:${recording}`);
    expect((await startProduction(id)).ok).toBe(true);
    expect((await getOrder(id))!.production!.shots.at(-1)!.line.ref).toBe(`b2:orders/${id}/dedication.mp3`);
    await eraseOrder(id, "test");
    o = (await getOrder(id))!;
    expect(o.nameCheck).toBeNull();
    expect(bucket.keys().filter((k) => k.endsWith(".mp3"))).toEqual([]);
  });

  it("copies that land after an erase are deleted, not kept (Codex review, stage 3 round 2)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    bucket.hooks.beforeCopy = async () => {
      await eraseOrder(id, "parent asked"); // the erase runs while the first copy is in flight
    };
    await secureOrderFiles(id);
    expect(bucket.keys()).toEqual([neighbour]);
    expect((await getOrder(id))!.photoRefs).toEqual([]);
  });

  it("a copy still in flight when another fails after an erase is cleaned up too (Codex review, stage 3 round 7)", async () => {
    const second = `photos/${hex(3)}.jpg`;
    bucket.add(second);
    await updateOrder(id, (o) => ({ ...o, photoRefs: [...o.photoRefs, `b2:${second}`] }));
    await transition(id, ["checkout"], "paid", "test");
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let erased = () => {};
    const afterErase = new Promise<void>((r) => (erased = r));
    bucket.hooks.copy = async (key, stage) => {
      if (key.endsWith("/photo-1.jpg") && stage === "write") await gate; // read its source, lands late
      if (key.endsWith("/photo-2.jpg") && stage === "read") await afterErase; // its source is gone by then: fails
    };
    const securing = secureOrderFiles(id);
    await new Promise((r) => setTimeout(r, 0));
    await eraseOrder(id, "parent asked");
    erased();
    await new Promise((r) => setTimeout(r, 0)); // photo-2 has failed by now; photo-1 is still in flight
    release();
    await securing;
    await new Promise((r) => setTimeout(r, 0));
    expect(bucket.keys()).toEqual([neighbour]); // photo-1's late copy didn't outlive the erase
  });
});

describe("the family's movie link (task 06)", () => {
  it("exists only for an approved movie", async () => {
    expect(await deliveryLink(id)).toBeNull(); // unpaid
    await readyOrder();
    const t = (await deliveryLink(id))!;
    expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(await deliveryLink(id)).toBe(t); // the same link until it is revoked
  });

  it("opens the movie through a short-lived signed address, never the file's own", async () => {
    const movie = await readyOrder();
    const t = (await deliveryLink(id))!;
    const r = await watch(watchUrl(t));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`https://signed.test/${movie}?ttl=600`);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const dl = await watch(watchUrl(t, "&download=1"));
    expect(dl.headers.get("location")).toContain("attachment");
  });

  it("gives the movie's cover and captions through the same link, and only while it works (task 13)", async () => {
    await readyOrder();
    const t = (await deliveryLink(id))!;
    const cover = await watch(watchUrl(t, "&part=cover"));
    expect(cover.status).toBe(302);
    expect(cover.headers.get("location")).toBe(`https://signed.test/orders/${id}/scene-1.jpg?ttl=600`);
    const cc = await watch(watchUrl(t, "&part=captions"));
    expect(cc.headers.get("content-type")).toBe("text/vtt; charset=utf-8");
    const vtt = await cc.text();
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("Zorbalina"); // the name as the family typed it
    expect(vtt).toContain(`00:00:${String((story.scenes.length - 1) * 10).padStart(2, "0")}.500 --> `);
    expect(cc.headers.get("cache-control")).toBe("no-store");
    await revokeDeliveryLink(id);
    expect((await watch(watchUrl(t, "&part=captions"))).status).toBe(404);
    expect((await watch(watchUrl(t, "&part=cover"))).status).toBe(404);
  });

  it("stops working at once when revoked; a new link is a new address", async () => {
    await readyOrder();
    const t = (await deliveryLink(id))!;
    expect(await revokeDeliveryLink(id)).toBe(true);
    expect(await movieForToken(t)).toBeNull();
    expect((await watch(watchUrl(t))).status).toBe(404);
    const t2 = (await deliveryLink(id))!;
    expect(t2).not.toBe(t);
    expect((await watch(watchUrl(t2))).status).toBe(302);
    expect((await watch(watchUrl(t))).status).toBe(404); // the old one stays dead
  });

  it("keeps showing the approved movie while a redo is made, and the new one only once it is approved (Codex review, stage 3 round 4)", async () => {
    const movie = await readyOrder();
    const t = (await deliveryLink(id))!;
    expect(await redo(id, story.scenes[0].key, "clip", "too dark")).toBe(true);
    const v2 = `orders/${id}/master-v2.mp4`;
    bucket.add(v2);
    await updateOrder(id, (o) => ({
      ...o,
      status: "review", // the new master is done but not approved (and may even have failed QC)
      production: { ...o.production!, master: { ...o.production!.master, status: "done", ref: `b2:${v2}` } },
    }));
    expect((await watch(watchUrl(t))).headers.get("location")).toContain(movie); // still v1
    expect(await approve(id)).toBe(true);
    expect((await watch(watchUrl(t))).headers.get("location")).toContain(v2);
  });

  it("refuses unknown and malformed tokens", async () => {
    await readyOrder();
    expect((await watch(watchUrl("A".repeat(32)))).status).toBe(404);
    expect((await watch(watchUrl("../../etc"))).status).toBe(404);
    expect((await watch(new Request("https://site.test/api/watch"))).status).toBe(404);
  });
});

describe("erasing an order (task 06)", () => {
  it("removes every stored version of every copy, scrubs the record and kills the link", async () => {
    await readyOrder();
    const t = (await deliveryLink(id))!;
    const before = bucket.count();
    const mine = before - 1; // everything except the neighbour's photo
    const r = (await eraseOrder(id, "parent asked"))!;
    expect(r.removedVersions).toBe(mine);
    expect(bucket.keys()).toEqual([neighbour]); // previews, originals, order copies, movie: all versions gone

    const o = (await getOrder(id))!;
    const json = JSON.stringify(o);
    expect(json).not.toContain("Zorbalina");
    expect(json).not.toContain("parent@site.test");
    expect(json).not.toContain("b2:");
    expect(o.erasedAt).toBeTruthy();
    expect(o.delivery?.revokedAt).toBeTruthy();
    expect(o.amountCents).toBeGreaterThan(0); // accounting stays
    expect(o.history.at(-1)!.note).toContain("data erased: parent asked");

    expect(await movieForToken(t)).toBeNull();
    expect((await watch(watchUrl(t))).status).toBe(404);
    expect(await deliveryLink(id)).toBeNull();
    expect(await kv().get(DRAFT(DRAFT_ID, "single"))).toBeNull(); // the next checkout starts a new order
    expect((await startProduction(id)).ok).toBe(false);
  });

  it("\"Find my order\" forgets the address: the email list entry goes with the erase (task 09)", async () => {
    await readyOrder();
    await indexOrderEmail(id, "parent@site.test");
    expect(await requestOrderLinks("parent@site.test")).toEqual([id]);
    await eraseOrder(id, "parent asked");
    expect(await requestOrderLinks("parent@site.test")).toEqual([]);
    const keys = [...(kv() as unknown as { data: Map<string, unknown> }).data.keys()];
    expect(keys.filter((k) => k.startsWith("orders:email:"))).toEqual([]);
  });

  it("an erase whose file deletion fails stays pending until it is finished (Codex review, stage 3 round 5)", async () => {
    await readyOrder();
    bucket.hooks.failDeletes = 1; // storage unreachable half-way
    await expect(eraseOrder(id, "parent asked")).rejects.toThrow("ServiceUnavailable");
    let o = (await getOrder(id))!;
    expect(o.erasedAt).toBeTruthy(); // scrubbed already
    expect(o.erasedFilesAt).toBeNull(); // but files remain: the desk shows "Finish erasing"
    expect(bucket.count(`orders/${id}/`)).toBeGreaterThan(0);
    expect((await listOrderIds("erasing")).ids).toEqual([id]);
    expect(await finishPendingErasures()).toBe(1); // what the daily cron runs
    o = (await getOrder(id))!;
    expect(o.erasedFilesAt).toBeTruthy();
    expect(o.eraseQueue).toEqual([]);
    expect(bucket.keys()).toEqual([neighbour]);
    expect((await listOrderIds("erasing")).ids).toEqual([]);
    expect(o.history.at(-1)!.note).toContain("erase finished");
    expect(await finishPendingErasures()).toBe(0);
  });

  it("closes an unpaid order's open checkout page first", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_test_1", sessionUrl: "https://checkout.test/1", expiresAt: 1 } }));
    await eraseOrder(id, "");
    expect(checkout.expire).toHaveBeenCalledWith("cs_test_1");
    expect((await getOrder(id))!.stripe.sessionUrl).toBe("");
  });

  it("closes a session a lost checkout attempt may have created, and scrubs its stored parameters (Codex review, stage 3 round 2)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    const params = JSON.stringify({ mode: "payment", customer_email: "parent@site.test" });
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, pending: { attempt: 1, params } } }));
    await eraseOrder(id, "");
    expect(checkout.create.mock.calls[0][1]).toEqual({ idempotencyKey: `checkout:${id}:1` }); // same key: Stripe returns that session
    expect(checkout.expire).toHaveBeenCalledWith("cs_test_replayed");
    const o = (await getOrder(id))!;
    expect(o.stripe.pending).toBeNull();
    expect(JSON.stringify(o)).not.toContain("parent@site.test");
  });

  it("if Stripe can't be reached, nothing is erased yet and the erase can simply be run again", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, pending: { attempt: 1, params: "{}" } } }));
    checkout.create.mockRejectedValueOnce(Object.assign(new Error("network"), { statusCode: undefined }));
    await expect(eraseOrder(id, "")).rejects.toThrow("network");
    expect((await getOrder(id))!.erasedAt).toBeFalsy();
    checkout.create.mockRejectedValueOnce(Object.assign(new Error("bad request"), { statusCode: 400 })); // no session for that key
    await eraseOrder(id, "");
    expect((await getOrder(id))!.erasedAt).toBeTruthy();
  });

  it("an erase that lands while production starts or a checkout click is saving is never undone (Codex review, stage 3 round 3)", async () => {
    // Runs the erase just before the next write to the order, i.e. after the writer read the order.
    const base = kv();
    let before: (() => Promise<unknown>) | null = null;
    setKvForTests({
      shared: false,
      get: (k) => base.get(k),
      set: (k, v, o) => base.set(k, v, o),
      del: (k) => base.del(k),
      incrBy: (k, by, t) => base.incrBy(k, by, t),
      apply: (st) => base.apply(st),
      cas: async (k, e, n) => {
        const hook = k.startsWith("order:") ? before : null;
        if (hook) {
          before = null;
          await hook();
        }
        return base.cas(k, e, n);
      },
    });
    await transition(id, ["checkout"], "paid", "test");
    before = () => eraseOrder(id, "parent asked");
    expect(await startProduction(id)).toEqual({ ok: false, error: "this order's data was erased" });
    let json = JSON.stringify(await getOrder(id));
    expect(json).not.toContain("Zorbalina");
    expect((await getOrder(id))!.production).toBeFalsy();

    // An unpaid order: a checkout click that read the draft link before the erase.
    const { id: other } = await orderForDraft("fedcba9876543210fedc", content, "v1");
    await kv().set(DRAFT("fedcba9876543210fedc", "single"), other); // the click already holds the link
    before = () => eraseOrder(other, "");
    await expect(orderForDraft("fedcba9876543210fedc", content, "v1")).rejects.toThrow("was erased");
    json = JSON.stringify(await getOrder(other));
    expect(json).not.toContain("Zorbalina");
    expect(json).not.toContain("parent@site.test");
    const next = await orderForDraft("fedcba9876543210fedc", content, "v1"); // the next click starts afresh
    expect(next.id).not.toBe(other);
  });

  it("a worker that finishes a job during an erase deletes its own file (Codex review, stage 3 round 2)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    await secureOrderFiles(id);
    await startProduction(id);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const good: MediaInfo = { container: "mp4", codec: "h264", duration: (scenes.length * SHOT_MS) / 1000, width: 1472, height: 624, fps: 24, audioCodec: "aac" };
    const provider: Provider = {
      submit: async () => `req-${++n}`,
      check: async () => ({ state: "done", url: "https://v3.fal.media/files/out.mp4" }),
      keep: async (orderId, name, _url, ext) => {
        await gate; // still downloading when the erase runs
        const key = `orders/${orderId}/${name}.${ext}`;
        bucket.add(key);
        return `b2:${key}`;
      },
      discard: (ref) => eraseStored([ref]).then(() => undefined),
      url: async (r) => r,
      music: async (u) => u,
      inspect: async () => good,
    };
    await advance(id, provider); // submits every clip and line
    const collecting = advance(id, provider); // collects: stuck in keep
    await new Promise((r) => setTimeout(r, 0));
    await eraseOrder(id, "parent asked");
    release();
    const did = await collecting;
    expect(did.some((d) => d.includes("discarded (order erased)"))).toBe(true);
    expect(bucket.keys()).toEqual([neighbour]); // nothing the worker stored after the erase is left
  });

  it("a late file whose deletion fails is handed to the erase retry, not forgotten (Codex review, stage 3 round 6)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    await secureOrderFiles(id);
    await startProduction(id);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    const provider: Provider = {
      submit: async () => `req-${++n}`,
      check: async () => ({ state: "done", url: "https://v3.fal.media/files/out.mp4" }),
      keep: async (orderId, name, _url, ext) => {
        await gate;
        const key = `orders/${orderId}/${name}.${ext}`;
        bucket.add(key);
        return `b2:${key}`;
      },
      discard: (ref) => eraseStored([ref]).then(() => undefined),
      url: async (r) => r,
      music: async (u) => u,
      inspect: async () => ({ container: "mp4", codec: "h264", duration: 50, width: 1472, height: 624, fps: 24, audioCodec: "aac" }),
    };
    await advance(id, provider);
    const collecting = advance(id, provider);
    await new Promise((r) => setTimeout(r, 0));
    await eraseOrder(id, "parent asked");
    expect((await getOrder(id))!.erasedFilesAt).toBeTruthy(); // the erase itself finished
    bucket.hooks.failDeletes = 1; // storage hiccups on the first late file
    release();
    await collecting;
    expect(bucket.count(`orders/${id}/`)).toBeGreaterThan(0); // one late file is left for now
    const o = (await getOrder(id))!;
    expect(o.erasedFilesAt).toBeNull(); // the desk shows "Finish erasing" again
    expect((await listOrderIds("erasing")).ids).toEqual([id]);
    expect(await finishPendingErasures()).toBe(1); // the daily cron
    expect(bucket.keys()).toEqual([neighbour]);
  });

  it("erase work handed over while a pass is deleting keeps the erase pending (Codex review, stage 3 round 7)", async () => {
    await readyOrder();
    bucket.hooks.beforeDelete = async () => {
      // The pass has its list; a late file lands and its clean-up hands the whole folder over (no single ref).
      bucket.add(`orders/${id}/late-copy.jpg`);
      await requeueErase(id, []);
    };
    await eraseOrder(id, "parent asked");
    let o = (await getOrder(id))!;
    expect(o.erasedFilesAt).toBeNull(); // not reported finished: this pass may have missed the late file
    expect((await listOrderIds("erasing")).ids).toEqual([id]);
    expect(o.history.at(-1)!.note).toContain("late files arrived meanwhile");
    expect(await finishPendingErasures()).toBe(1); // the daily cron runs another pass
    o = (await getOrder(id))!;
    expect(o.erasedFilesAt).toBeTruthy();
    expect(bucket.keys()).toEqual([neighbour]);
    expect((await listOrderIds("erasing")).ids).toEqual([]);
  });

  it("a finished erase taken off the list is listed again if new erase work slipped in (Codex review, stage 3 round 7)", async () => {
    await readyOrder();
    await eraseOrder(id, "parent asked");
    // A late requeue's order update lands, its markErasing finds the order still listed, then the finished
    // pass removes it from the list: the re-check puts it back.
    await markErasing(id);
    await updateOrder(id, (o) => ({ ...o, erasedFilesAt: null, eraseRequests: (o.eraseRequests ?? 0) + 1 }));
    await unmarkErasing(id);
    expect((await listOrderIds("erasing")).ids).toEqual([id]);
  });

  it("a master stored during an erase is deleted even when its inspection fails (Codex review, stage 3 round 8)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    await secureOrderFiles(id);
    await startProduction(id);
    // Every shot is done; only the master is still running at the provider.
    await updateOrder(id, (o) => {
      const p = o.production!;
      const done = (ref: string) => ({ status: "done" as const, ref, requestId: "x", error: "" });
      return {
        ...o,
        production: {
          ...p,
          shots: p.shots.map((s, i) => ({ ...s, clip: { ...s.clip, ...done(`b2:orders/${id}/clip-${i}.mp4`) }, line: { ...s.line, ...done(`b2:orders/${id}/line-${i}.mp3`) } })),
          master: { ...p.master, status: "running", requestId: "req-master", at: Date.now() },
        },
      };
    });
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const provider: Provider = {
      submit: async () => "unused",
      check: async () => ({ state: "done", url: "https://v3.fal.media/files/master.mp4" }),
      keep: async (orderId, name, _url, ext) => {
        await gate; // still storing when the erase runs
        const key = `orders/${orderId}/${name}.${ext}`;
        bucket.add(key);
        return `b2:${key}`;
      },
      discard: (ref) => eraseStored([ref]).then(() => undefined),
      url: async (r) => r,
      music: async (u) => u,
      inspect: async () => {
        throw new Error("metadata service down");
      },
    };
    const collecting = advance(id, provider);
    await new Promise((r) => setTimeout(r, 0));
    await eraseOrder(id, "parent asked");
    release();
    const did = await collecting;
    expect(did.some((d) => d.startsWith("master") && d.includes("discarded (order erased)"))).toBe(true);
    expect(bucket.keys()).toEqual([neighbour]);
  });

  it("counts provider copies it can't delete (they expire within 30 days)", async () => {
    const { id: other } = await orderForDraft("fedcba9876543210fedc", { ...content, photoRefs: ["https://v3.fal.media/files/p.jpg"] }, "v1");
    const r = (await eraseOrder(other, ""))!;
    expect(r.providerCopies).toBe(1);
  });
});

describe("deleting a preview from the preview page (task 06)", () => {
  it("deletes the draft's photos and previews, every version", async () => {
    const r = await erasePreview([`b2:${photo}`, `b2:${portrait}`]);
    expect(r.removedVersions).toBe(4);
    expect(bucket.keys()).not.toContain(photo);
    expect(bucket.keys()).not.toContain(portrait);
  });

  const previewFiles = [`b2:${photo}`, `b2:${portrait}`, ...scenes.map((k) => `b2:${k}`)];

  it("takes its unpaid order with it: the checkout page closes and the deleted preview can't be paid for (Codex review, stage 4)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_other_tab", sessionUrl: "https://checkout.test/1", expiresAt: 1 } }));
    const r = await erasePreview(previewFiles, [], DRAFT_ID);
    expect(r.ordersKept).toBe(0);
    expect(checkout.expire).toHaveBeenCalledWith("cs_other_tab");
    expect((await getOrder(id))!).toMatchObject({ childName: "", email: "", erasedAt: expect.any(String) });
    expect(bucket.keys()).not.toContain(photo);
    expect(await previewDeleted(DRAFT_ID)).toBe(true);
    // A checkout click that was already on its way makes a new order after the deletion: it is erased at once.
    const late = await orderForDraft(DRAFT_ID, content, "v1");
    expect(late.id).not.toBe(id);
    expect(await dropOrderOfDeletedPreview(late)).toBe(true);
    expect((await getOrder(late.id))!.erasedAt).toBeTruthy();
    expect(await previewDeleted("fedcba9876543210fedc")).toBe(false); // other previews are untouched
  });

  it("a paid order secures its own copies before the preview's originals go (Codex review, stage 4)", async () => {
    await transition(id, ["checkout"], "paid", "test"); // its post-payment copy hasn't run yet
    const r = await erasePreview(previewFiles, [], DRAFT_ID);
    expect(r.ordersKept).toBe(1);
    const o = (await getOrder(id))!;
    expect(o.erasedAt).toBeUndefined();
    expect(o.filesSecuredAt).toBeTruthy();
    expect(bucket.keys()).toEqual(expect.arrayContaining([`orders/${id}/photo-1.jpg`, `orders/${id}/portrait.png`, `orders/${id}/scene-1.jpg`]));
    expect(bucket.keys()).not.toContain(photo); // the preview's own copy is gone
    expect(await dropOrderOfDeletedPreview(o)).toBe(false); // a paid order is never dropped
  });

  it("a payment recorded while the preview is being deleted keeps the movie (Codex review, stage 4 round 18)", async () => {
    // The webhook marks the order paid after the deletion read it as unpaid, before the erase scrubs it.
    const base = kv();
    let paid = false;
    setKvForTests({
      shared: false,
      get: (k) => base.get(k),
      set: (k, v, o) => base.set(k, v, o),
      del: (k) => base.del(k),
      incrBy: (k, by, t) => base.incrBy(k, by, t),
      apply: (st) => base.apply(st),
      cas: async (k, e, n) => {
        if (k === "orders:erasing" && !paid) {
          paid = true;
          await transition(id, ["checkout"], "paid", "test");
        }
        return base.cas(k, e, n);
      },
    });
    const r = await erasePreview(previewFiles, [], DRAFT_ID);
    expect(paid).toBe(true);
    expect(r.ordersKept).toBe(1);
    const o = (await getOrder(id))!;
    expect(o).toMatchObject({ status: "paid", childName: "Zorbalina", email: "parent@site.test" });
    expect(o.erasedAt).toBeUndefined();
    expect(o.filesSecuredAt).toBeTruthy();
    expect(bucket.keys()).toEqual(expect.arrayContaining([`orders/${id}/photo-1.jpg`, `orders/${id}/portrait.png`, `orders/${id}/scene-1.jpg`]));
    expect(bucket.keys()).not.toContain(photo); // the preview's own copy is gone
    expect((await listOrderIds("erasing")).ids).toEqual([]);
  });

  it("a checkout Stripe completed before its webhook arrived keeps its order (Codex review, stage 4 round 20)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_done", sessionUrl: "https://checkout.test/1", expiresAt: 1 } }));
    checkout.retrieve.mockImplementation(async (sid: string) => ({ id: sid, status: "complete", payment_status: "paid", payment_intent: "pi_1" }));
    const r = await erasePreview(previewFiles, [], DRAFT_ID);
    expect(r.ordersKept).toBe(1);
    expect(checkout.expire).not.toHaveBeenCalled();
    const o = (await getOrder(id))!;
    expect(o).toMatchObject({ status: "checkout", childName: "Zorbalina" }); // the webhook marks it paid when it comes
    expect(o.erasedAt).toBeUndefined();
    expect(o.filesSecuredAt).toBeTruthy();
    expect(bucket.keys()).toEqual(expect.arrayContaining([`orders/${id}/photo-1.jpg`, `orders/${id}/scene-1.jpg`]));
    expect(bucket.keys()).not.toContain(photo);
    expect((await listOrderIds("erasing")).ids).toEqual([]);
  });

  it("a bank payment on its way keeps its order; one that failed doesn't (Codex review, stage 4 round 20)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_bank", sessionUrl: "https://checkout.test/1", expiresAt: 1 } }));
    checkout.retrieve.mockImplementation(async (sid: string) => ({ id: sid, status: "complete", payment_status: "unpaid", payment_intent: "pi_bank" }));
    intents.status = "processing";
    expect(await eraseOrder(id, "the family deleted the preview", { unpaidOnly: true })).toBeNull();
    expect((await getOrder(id))!.erasedAt).toBeUndefined();
    intents.status = "requires_payment_method"; // the bank refused it: nothing is coming
    expect(await eraseOrder(id, "the family deleted the preview", { unpaidOnly: true })).not.toBeNull();
    expect((await getOrder(id))!.erasedAt).toBeTruthy();
  });

  it("the daily check never starts an erase of an order that took money (Codex review, stage 4 round 18)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    await markErasing(id); // an erase that stopped before its fence (it failed, or a payment won the race)
    expect(await finishPendingErasures()).toBe(0);
    expect((await getOrder(id))!).toMatchObject({ status: "paid", childName: "Zorbalina" });
    expect((await listOrderIds("erasing")).ids).toEqual([]);
    // An unpaid one is still finished (a preview deletion that failed half-way).
    const other = (await orderForDraft("fedcba9876543210fedc", content, "v1")).id;
    await markErasing(other);
    expect(await finishPendingErasures()).toBe(1);
    expect((await getOrder(other))!.erasedAt).toBeTruthy();
  });

  it("if the paid order's copy fails, nothing is deleted and the family can try again (Codex review, stage 4)", async () => {
    await transition(id, ["checkout"], "paid", "test");
    bucket.hooks.copy = async (key) => {
      if (key.includes("scene-2")) throw new Error("storage busy");
    };
    await expect(erasePreview(previewFiles, [], DRAFT_ID)).rejects.toThrow("storage busy");
    expect(bucket.keys()).toEqual(expect.arrayContaining([photo, portrait, ...scenes]));
    bucket.hooks.copy = null;
    expect((await erasePreview(previewFiles, [], DRAFT_ID)).ordersKept).toBe(1);
    expect(bucket.keys()).not.toContain(photo);
  });

  it("never touches order files or anything that isn't a preview reference", async () => {
    await readyOrder();
    const before = bucket.count(`orders/${id}/`);
    const r = await erasePreview([`b2:orders/${id}/movie.mp4`, `b2:orders/${id}/`, "b2:secrets/x.jpg", 42, null]);
    expect(r.removedVersions).toBe(0);
    expect(bucket.count(`orders/${id}/`)).toBe(before);
  });

  const JOB = "0f0e0d0c-1111-2222-3333-444455556666";
  const poll = async () => (await job(new Request(`https://site.test/api/job?id=${JOB}&kind=image`))).json();
  const jobFiles = () => bucket.keys().filter((k) => k.includes(JOB));

  it("a scene still being collected when the family deletes is not kept, even if it lands after (Codex review, stage 3 round 9)", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal("fetch", async () => {
      await gate; // the poll is downloading the finished scene
      return new Response(new Uint8Array([1, 2, 3]));
    });
    const polling = poll();
    await new Promise((r) => setTimeout(r, 0));
    await erasePreview([`b2:${photo}`], [JOB]); // the browser doesn't have the scene's reference yet
    release();
    expect((await polling).status).toBe("failed");
    expect(jobFiles()).toEqual([]);
    expect((await poll()).status).toBe("failed"); // a later poll (another tab) doesn't store it again
    expect(jobFiles()).toEqual([]);
  });

  it("a result stored just before the delete is deleted by its job id alone (Codex review, stage 3 round 9)", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    expect((await poll()).status).toBe("done");
    expect(jobFiles()).toEqual([`previews/${JOB}.jpg`]);
    await erasePreview([], [JOB]);
    expect(jobFiles()).toEqual([]);
    const other = await erasePreview([], ["../photos/x", 42, "previews/"]); // not job ids: ignored
    expect(other.removedVersions).toBe(0);
    expect(bucket.keys()).toContain(neighbour);
  });

  it("a late copy whose deletion storage refuses is queued and finished by the daily cron (Codex review, stage 3 round 10)", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal("fetch", async () => {
      await gate;
      return new Response(new Uint8Array([1, 2, 3]));
    });
    const polling = poll();
    await new Promise((r) => setTimeout(r, 0));
    await erasePreview([], [JOB]);
    bucket.hooks.failDeletes = 1; // storage hiccups when the late copy deletes itself
    release();
    expect((await polling).status).toBe("failed");
    expect(jobFiles()).toEqual([`previews/${JOB}.jpg`]); // still there, but queued
    expect(await finishPreviewErasures()).toBe(1); // what the daily cron runs
    expect(jobFiles()).toEqual([]);
    expect(await finishPreviewErasures()).toBe(0);
  });

  it("a late copy queued again while the cron deletes the job stays queued for the next pass (Codex review, task 11 round 2)", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    expect((await poll()).status).toBe("done"); // stored
    bucket.hooks.failDeletes = 1;
    await erasePreview([], [JOB]); // storage refuses: queued
    expect(jobFiles()).toEqual([`previews/${JOB}.jpg`]);
    // The cron lists the job's files, then, at its first delete, a late copy lands (a new version the listing
    // didn't see) and that copy's own delete fails, so it asks for the job to be deleted again.
    bucket.hooks.beforeDelete = async () => {
      bucket.add(`previews/${JOB}.jpg`);
      bucket.hooks.failDeletes = 1;
      await dropPreviewJob(JOB);
    };
    expect(await finishPreviewErasures()).toBe(1);
    expect(jobFiles()).toEqual([`previews/${JOB}.jpg`]); // the late copy is still stored…
    expect(await finishPreviewErasures()).toBe(1); // …and still queued: the next pass deletes it
    expect(jobFiles()).toEqual([]);
    expect(await finishPreviewErasures()).toBe(0);
  });

  it("a preview delete that storage refuses half-way is queued, not lost (Codex review, stage 3 round 10)", async () => {
    bucket.hooks.failDeletes = 1;
    const r = await erasePreview([`b2:${photo}`, `b2:${portrait}`]);
    expect(r.queued).toBe(2);
    expect(await finishPreviewErasures()).toBe(2);
    expect(bucket.keys()).not.toContain(photo);
    expect(bucket.keys()).not.toContain(portrait);
  });

  describe("a picture or clip submitted while the preview is deleted (Codex review, stage 4 round 21)", () => {
    let ip = 0;
    const clip = () =>
      submitClip(
        new Request("https://site.test/api/preview/clip", {
          method: "POST",
          headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.1.0.${++ip}`, "x-draft": DRAFT_ID },
          body: JSON.stringify({ story: "ocean-quest", scene: story.scenes[0].key, imageRef: `b2:${scenes[0]}` }),
        }),
      );
    const pollClip = async () => (await job(new Request(`https://site.test/api/job?id=${CLIP_JOB}&kind=image`))).json();
    const clipFiles = () => bucket.keys().filter((k) => k.includes(CLIP_JOB));
    beforeEach(() => {
      clipJobs.during = null;
      vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
    });

    it("a job submitted during the deletion is fenced, and its result is never stored", async () => {
      clipJobs.during = () => erasePreview(previewFiles, [], DRAFT_ID); // the family deletes while the clip is sent
      const r = await clip();
      expect(r.status).toBe(410);
      expect((await pollClip()).status).toBe("failed"); // another tab polling it stores nothing
      expect(clipFiles()).toEqual([]);
    });

    it("a job whose id never reached the browser is deleted with the preview by the draft's own list", async () => {
      expect((await clip()).status).toBe(200);
      await erasePreview(previewFiles, [], DRAFT_ID); // the browser didn't know the job yet
      expect((await pollClip()).status).toBe("failed");
      expect(clipFiles()).toEqual([]);
      expect((await clip()).status).toBe(410); // nothing new for a deleted preview
    });
  });

  describe("the studio narration (it says the child's name)", () => {
    const record = () =>
      narrate(
        new Request("https://site.test/api/studio/voice", {
          method: "POST",
          headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-draft": DRAFT_ID, cookie: `tmm_studio=${studioToken("studio-key")}` },
          body: JSON.stringify({ story: "ocean-quest", lang: "en", name: "Zorbalina" }),
        }),
      );
    const voiceFiles = () => bucket.keys().filter((k) => k.endsWith(".mp3"));
    beforeEach(() => {
      vi.stubEnv("STUDIO_KEY", "studio-key");
      voiceJobs.ids.length = 0;
    });

    it("a recording that lands while the preview is deleted is not kept (Codex review, stage 4 round 19)", async () => {
      let deleting: Promise<unknown> | null = null;
      vi.stubGlobal("fetch", async () => {
        deleting ??= erasePreview(previewFiles, [], DRAFT_ID); // the family deletes while the lines are being stored
        await deleting;
        return new Response(new Uint8Array([1, 2, 3]));
      });
      const r = await record();
      expect(r.status).toBe(410);
      expect(voiceJobs.ids.length).toBe(story.scenes.length);
      expect(voiceFiles()).toEqual([]);
      expect((await record()).status).toBe(410); // and nothing new is recorded for the deleted preview
    });

    it("a recording the browser never got is deleted with the preview by its job id (Codex review, stage 4 round 19)", async () => {
      vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1, 2, 3])));
      const r = await record();
      expect(r.status).toBe(200);
      expect(voiceFiles().length).toBe(story.scenes.length);
      await erasePreview(previewFiles, [], DRAFT_ID); // its answer never reached this draft (started over meanwhile)
      expect(voiceFiles()).toEqual([]);
      expect(bucket.keys()).toContain(neighbour);
    });
  });

  it("the endpoint refuses other sites and bad bodies", async () => {
    const post = (body: unknown, origin = "https://site.test") =>
      erase(new Request("https://site.test/api/erase", { method: "POST", headers: { origin, host: "site.test" }, body: JSON.stringify(body) }));
    expect((await post({ refs: [`b2:${photo}`] }, "https://evil.test")).status).toBe(403);
    expect(bucket.keys()).toContain(photo);
    expect((await post({})).status).toBe(400);
    const ok = await post({ refs: [`b2:${photo}`] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, removedVersions: 2 });
  });
});
