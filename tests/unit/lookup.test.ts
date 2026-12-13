import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lookupEmail } from "@/lib/fulfil";
import { type Kv, MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { LOOKUPS_PER_DAY, indexOrderEmail, requestOrderLinks, unindexOrderEmail } from "@/lib/lookup";
import { type OrderContent, getOrder, orderForDraft, orderNumber, transition, updateOrder } from "@/lib/orders";

// "Find my order" (audit task 09): the order's links go only to the address it was placed with.

const content: OrderContent = {
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  age: 4,
  relationship: "Mom",
  look: "toon",
  email: "Parent@Site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: [],
};

let id = "";
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  id = (await orderForDraft("0123456789abcdef0123", content, "v1")).id;
});
afterEach(() => setKvForTests(null));

const paid = async () => {
  await transition(id, ["checkout"], "paid", "test");
  await indexOrderEmail(id, content.email);
};
const lookups = async () => (await getOrder(id))!.outbox.filter((x) => x.kind === "customer-lookup");

describe("Find my order (task 09)", () => {
  it("queues the order's links for a paid order, whatever the case and spaces of the address", async () => {
    await paid();
    expect(await requestOrderLinks("  parent@site.TEST ")).toEqual([id]);
    expect(await lookups()).toHaveLength(1);
  });

  it("finds nothing for another address, an unpaid order or an unlisted one, and says so to no one", async () => {
    expect(await requestOrderLinks("parent@site.test")).toEqual([]); // not paid, not listed
    await indexOrderEmail(id, content.email);
    expect(await requestOrderLinks("parent@site.test")).toEqual([]); // listed but unpaid
    await transition(id, ["checkout"], "paid", "test");
    expect(await requestOrderLinks("someone@else.test")).toEqual([]);
    expect(await lookups()).toHaveLength(0);
  });

  it(`sends at most ${LOOKUPS_PER_DAY} a day per order`, async () => {
    await paid();
    for (let i = 0; i < 5; i++) await requestOrderLinks(content.email);
    expect(await lookups()).toHaveLength(LOOKUPS_PER_DAY);
    expect(await requestOrderLinks(content.email, Date.now() + 25 * 3600_000)).toEqual([id]); // the next day
  });

  it("an index entry left by an erase is dropped by the next lookup; an emptied list leaves nothing behind", async () => {
    await paid();
    await updateOrder(id, (o) => ({ ...o, erasedAt: new Date().toISOString(), email: "" }));
    expect(await requestOrderLinks(content.email)).toEqual([]);
    const keys = [...(kv() as unknown as { data: Map<string, unknown> }).data.keys()];
    expect(keys.some((k) => k.startsWith("orders:email:"))).toBe(false);
    await unindexOrderEmail(id, content.email); // nothing to remove: fine
  });

  it("an erase emptying the list doesn't drop an order that a payment adds at the same moment (Codex review, task 09)", async () => {
    await paid();
    const other = (await orderForDraft("fedcba9876543210fedc", content, "v1")).id;
    await transition(other, ["checkout"], "paid", "test");
    // The payment of the other order lands right before the erase writes the emptied list.
    const store = kv() as MemoryKv;
    let raced = false;
    const race = async (k: string) => {
      if (raced || !k.startsWith("orders:email:")) return;
      raced = true;
      const raw = await store.get(k);
      await store.cas(k, raw, JSON.stringify([other, ...(raw ? (JSON.parse(raw) as string[]) : [])]));
    };
    const wrapped: Kv = {
      shared: true,
      get: (k) => store.get(k),
      set: (k, v, o) => store.set(k, v, o),
      incrBy: (k, by, t) => store.incrBy(k, by, t),
      apply: (st) => store.apply(st),
      del: async (k) => {
        await race(k);
        return store.del(k);
      },
      cas: async (k, e, n) => {
        if (n === null) await race(k);
        return store.cas(k, e, n);
      },
    };
    setKvForTests(wrapped);
    await unindexOrderEmail(id, content.email);
    expect(raced).toBe(true);
    expect(await requestOrderLinks(content.email)).toEqual([other]);
  });

  it("the email goes to the order's own address, names no child in the subject, and links the movie only once delivered", async () => {
    await paid();
    const o = (await getOrder(id))!;
    const m = lookupEmail(o, "https://site.test")!;
    expect(m.to).toBe(content.email);
    expect(m.subject).toBe(`Your order · ${orderNumber(id)}`);
    expect(m.subject).not.toContain("Zorbalina");
    expect(m.text).toContain(`https://site.test/success?order=${id}`);
    expect(m.text).not.toContain("/watch?t=");
    const delivered = { ...o, status: "delivered" as const, delivery: { token: "T".repeat(32), createdAt: "", revokedAt: null } };
    expect(lookupEmail(delivered as typeof o, "https://site.test")!.text).toContain(`https://site.test/watch?t=${"T".repeat(32)}`);
    expect(lookupEmail({ ...o, erasedAt: "2026-01-01T00:00:00Z" }, "https://site.test")).toBeNull();
  });
});
