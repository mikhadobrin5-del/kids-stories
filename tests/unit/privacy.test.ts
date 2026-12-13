import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { B2_ENV, shared as bucket } from "../helpers/fake-b2";
import { MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { DRAFT, type OrderContent, getOrder, orderForDraft, transition, updateOrder } from "@/lib/orders";
import { deliveryLink, eraseOrder, erasePreview, movieForToken, revokeDeliveryLink, secureOrderFiles } from "@/lib/privacy";
import { startProduction } from "@/lib/production";
import { getStory } from "@/lib/stories";
import { GET as watch } from "@/app/api/watch/route";
import { POST as erase } from "@/app/api/erase/route";

vi.mock("@aws-sdk/client-s3", async () => {
  const f = await import("../helpers/fake-b2");
  return f.fakeS3Module(f.shared);
});
vi.mock("@aws-sdk/s3-request-presigner", async () => (await import("../helpers/fake-b2")).fakePresigner());
const expire = vi.hoisted(() => vi.fn(async (id: string) => ({ id })));
vi.mock("@/lib/stripe", () => ({ stripe: () => ({ checkout: { sessions: { expire } } }) }));

// Task 06: one policy for a family's data. These tests run against an in-memory B2 that keeps every version,
// like the real bucket, so "deleted" means no version of the file is left anywhere in it.

const story = getStory("dino-valley")!;
const hex = (n: number) => n.toString(16).padStart(20, "0");
const DRAFT_ID = "0123456789abcdef0123";
const photo = `photos/${hex(1)}.jpg`;
const portrait = `previews/${hex(2)}.png`;
const scenes = story.scenes.map((_, i) => `previews/${hex(10 + i)}.jpg`);
const content: OrderContent = {
  story: "dino-valley",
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
  bucket.add(photo, 2); // re-uploaded once: two versions
  bucket.add(portrait);
  bucket.add(portrait, 1, true); // and a delete marker
  scenes.forEach((k) => bucket.add(k));
  bucket.add(neighbour);
  expire.mockClear();
  id = (await orderForDraft(DRAFT_ID, content, "v1")).id;
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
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
    status: "ready",
    production: { ...o.production!, master: { ...o.production!.master, status: "done", ref: `b2:${movie}` } },
  }));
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
    await secureOrderFiles(id); // twice is harmless: order files are not copied again
    expect((await getOrder(id))!.previewRefs).toHaveLength(2 + scenes.length);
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

  it("closes an unpaid order's open checkout page first", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
    await updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_test_1", sessionUrl: "https://checkout.test/1", expiresAt: 1 } }));
    await eraseOrder(id, "");
    expect(expire).toHaveBeenCalledWith("cs_test_1");
    expect((await getOrder(id))!.stripe.sessionUrl).toBe("");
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

  it("never touches order files or anything that isn't a preview reference", async () => {
    await readyOrder();
    const before = bucket.count(`orders/${id}/`);
    const r = await erasePreview([`b2:orders/${id}/movie.mp4`, `b2:orders/${id}/`, "b2:secrets/x.jpg", 42, null]);
    expect(r.removedVersions).toBe(0);
    expect(bucket.count(`orders/${id}/`)).toBe(before);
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
