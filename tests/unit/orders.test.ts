import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, indexPaidOrder, listOrderIds, orderForDraft, orderNumber, transition } from "@/lib/orders";

const content: OrderContent = {
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg"],
};
const draft = "0123456789abcdef0123";

beforeEach(() => setKvForTests(new MemoryKv()));
afterEach(() => setKvForTests(null));

describe("orders (task 04)", () => {
  it("creates one order per draft and offer, even for simultaneous requests", async () => {
    const orders = await Promise.all(Array.from({ length: 6 }, () => orderForDraft(draft, content, "v1")));
    expect(new Set(orders.map((o) => o.id)).size).toBe(1);
    const o = orders[0];
    expect(o.id).toMatch(/^ord_[0-9a-f]{20}$/);
    expect(o).toMatchObject({ status: "checkout", amountCents: 3900, currency: "usd", consent: { version: "v1" } });
    expect(orderNumber(o.id)).toMatch(/^TM-[0-9A-F]{4}-[0-9A-F]{4}$/);
  });
  it("heals a draft link whose order was never written (Codex review, stage 2 round 2)", async () => {
    await kv().set(`draft-order:${draft}:single`, "ord_0123456789abcdef0123", {});
    const o = await orderForDraft(draft, content, "v1");
    expect(o.id).toBe("ord_0123456789abcdef0123");
    expect((await getOrder(o.id))?.status).toBe("checkout");
  });
  it("takes the latest content while unpaid, and never changes a paid order", async () => {
    const o = await orderForDraft(draft, content, "v1");
    const updated = await orderForDraft(draft, { ...content, sceneRefs: ["https://v3.fal.media/files/s2.jpg"] }, "v1");
    expect(updated.id).toBe(o.id);
    expect(updated.sceneRefs).toEqual(["https://v3.fal.media/files/s2.jpg"]);
    await transition(o.id, ["checkout"], "paid", "test");
    const after = await orderForDraft(draft, { ...content, childName: "Other" }, "v1");
    expect(after.status).toBe("paid");
    expect(after.childName).toBe("Zorbalina");
  });
  it("moves status only from the allowed states, once, under concurrency", async () => {
    const o = await orderForDraft(draft, content, "v1");
    const results = await Promise.all(Array.from({ length: 5 }, () => transition(o.id, ["checkout"], "paid", "race")));
    expect(results.filter((r) => r.moved)).toHaveLength(1);
    const stored = await getOrder(o.id);
    expect(stored?.status).toBe("paid");
    expect(stored?.history.filter((h) => h.status === "paid")).toHaveLength(1);
    expect((await transition(o.id, ["checkout"], "payment_pending", "late")).moved).toBe(false);
  });
  it("keeps every concurrent change (compare-and-set retries)", async () => {
    const o = await orderForDraft(draft, content, "v1");
    await Promise.all(Array.from({ length: 6 }, (_, i) => transition(o.id, ["checkout"], "checkout", `note ${i}`)));
    expect((await getOrder(o.id))?.history).toHaveLength(7);
  });
  it("ignores malformed ids", async () => {
    expect(await getOrder("ord_../../x")).toBeNull();
  });
});

describe("order lists (Codex review, stage 3)", () => {
  it("an order whose first indexing failed is listed again on the next click", async () => {
    const store = new MemoryKv();
    let refuse = true;
    setKvForTests({
      shared: false,
      get: (k) => store.get(k),
      set: (k, v, o) => store.set(k, v, o),
      del: (k) => store.del(k),
      incrBy: (k, b, t) => store.incrBy(k, b, t),
      cas: (k, e, n) => (k === "orders:index" && refuse ? Promise.reject(new Error("store down")) : store.cas(k, e, n)),
      apply: (st) => store.apply(st),
    });
    const { id } = await orderForDraft(draft, content, "v1"); // the order is saved even though the list write failed
    expect((await listOrderIds("all")).ids).toEqual([]);
    refuse = false;
    await orderForDraft(draft, content, "v1");
    expect((await listOrderIds("all")).ids).toEqual([id]);
  });

  it("keeps every paid order, pages through them, and adds each once", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 2500; i++) ids.push(`ord_${i.toString(16).padStart(20, "0")}`);
    await kv().set("orders:paid", JSON.stringify(ids.slice(1))); // a long history, built up over time
    await indexPaidOrder(ids[0]);
    await indexPaidOrder(ids[0]);
    const first = await listOrderIds("paid", 0, 100);
    expect(first.total).toBe(2500); // never trimmed, unlike the list of all checkouts
    expect(first.ids[0]).toBe(ids[0]);
    expect((await listOrderIds("paid", 2400, 100)).ids.at(-1)).toBe(ids[2499]);
  });
});
