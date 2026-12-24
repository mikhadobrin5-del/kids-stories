import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryKv } from "@/lib/kv";
import type { OrderContent } from "@/lib/orders";

const { flushOutbox } = vi.hoisted(() => ({ flushOutbox: vi.fn(async () => 1) }));
vi.mock("@/lib/fulfil", () => ({ flushOutbox }));
const { secureOrderFiles } = vi.hoisted(() => ({ secureOrderFiles: vi.fn(async () => undefined) }));
vi.mock("@/lib/privacy", async (original) => ({ ...(await original<typeof import("@/lib/privacy")>()), secureOrderFiles }));

// The order desk shows children's photos and parents' emails: it must stay closed without the studio key.
async function load(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  (await import("@/lib/kv")).setKvForTests(new MemoryKv());
  return {
    desk: await import("@/app/api/studio/orders/route"),
    hook: await import("@/app/api/production/hook/route"),
    cron: await import("@/app/api/cron/route"),
    studio: await import("@/lib/studio"),
    orders: await import("@/lib/orders"),
    kv: await import("@/lib/kv"),
  };
}
afterEach(() => vi.unstubAllEnvs());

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

const get = (cookie = "") => new Request("https://site.test/api/studio/orders", { headers: cookie ? { cookie } : {} });

describe("order desk access (tasks 05, 06)", () => {
  it("is closed when no studio key is configured, even though the studio tools would be open", async () => {
    const { desk, studio } = await load({ STUDIO_KEY: "" });
    expect(studio.isStudio(get())).toBe(true); // tools: open without a key (capped budget)
    expect((await desk.GET(get())).status).toBe(401); // the desk: never
  });
  it("needs the studio cookie", async () => {
    const { desk, studio } = await load({ STUDIO_KEY: "k-123" });
    expect((await desk.GET(get())).status).toBe(401);
    expect((await desk.GET(get("tmm_studio=wrong"))).status).toBe(401);
    const ok = await desk.GET(get(`tmm_studio=${studio.studioToken("k-123")}`));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ orders: [], total: 0, next: null });
  });
  it("refuses actions from another site before anything else", async () => {
    const { desk, studio } = await load({ STUDIO_KEY: "k-123" });
    const r = await desk.POST(
      new Request("https://site.test/api/studio/orders", {
        method: "POST",
        headers: { origin: "https://evil.test", host: "site.test", cookie: `tmm_studio=${studio.studioToken("k-123")}` },
        body: JSON.stringify({ action: "start", id: "ord_0123456789abcdef0123" }),
      }),
    );
    expect(r.status).toBe(403);
  });
  it("the worker's entry points check the site and the rate limit first (Codex review, stage 3)", async () => {
    const { hook, cron } = await load({ STUDIO_KEY: "k-123", CRON_SECRET: "c-1" });
    const evil = { origin: "https://evil.test", host: "site.test" };
    expect((await hook.POST(new Request("https://site.test/api/production/hook?order=ord_0123456789abcdef0123&sig=x", { method: "POST", headers: evil }))).status).toBe(403);
    expect((await cron.GET(new Request("https://site.test/api/cron", { headers: { ...evil, authorization: "Bearer c-1" } }))).status).toBe(403);
  });
  it("the fal webhook needs the per-order signature", async () => {
    const { hook } = await load({ STUDIO_KEY: "k-123" });
    const r = await hook.POST(new Request("https://site.test/api/production/hook?order=ord_0123456789abcdef0123&sig=nope", { method: "POST" }));
    expect(r.status).toBe(404);
  });
  it("the daily worker needs the cron secret", async () => {
    const { cron } = await load({ CRON_SECRET: "" });
    expect((await cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer " } }))).status).toBe(404);
    const withSecret = await load({ CRON_SECRET: "c-1" });
    expect((await withSecret.cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer x" } }))).status).toBe(404);
    const ok = await withSecret.cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer c-1" } }));
    expect(await ok.json()).toEqual({ orders: 0, advanced: 0, emails: 0, erasures: 0, previewErasures: 0, reminders: 0, complete: true });
  });

  it("the daily worker walks every paid order, not only the newest (Codex review, stage 3)", async () => {
    const { cron, orders, kv } = await load({ CRON_SECRET: "c-1" });
    // 450 paid orders; the oldest still owes an email.
    const { id } = await orders.orderForDraft("0123456789abcdef0123", content, "v1");
    await orders.updateOrder(id, (o) => ({ ...o, status: "delivered", outbox: [{ ...orders.outboxItem("customer-paid") }] }));
    const newer = Array.from({ length: 449 }, (_, i) => `ord_${(i + 1).toString(16).padStart(20, "0")}`);
    await kv.kv().set("orders:paid", JSON.stringify([...newer, id]));
    flushOutbox.mockClear();
    const r = await cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer c-1" } }));
    expect(await r.json()).toMatchObject({ orders: 450, emails: 1, complete: true });
    expect(flushOutbox).toHaveBeenCalledWith(id);
  });
  it("a run cut short by its time budget is continued by the next one, so old orders are reached (Codex review, task 11 round 2)", async () => {
    const { cron, orders, kv } = await load({ CRON_SECRET: "c-1" });
    const { id } = await orders.orderForDraft("0123456789abcdef0123", content, "v1");
    await orders.updateOrder(id, (o) => ({ ...o, status: "delivered", outbox: [{ ...orders.outboxItem("customer-paid") }] }));
    const newer = Array.from({ length: 449 }, (_, i) => `ord_${(i + 1).toString(16).padStart(20, "0")}`);
    await kv.kv().set("orders:paid", JSON.stringify([...newer, id]));
    flushOutbox.mockClear();
    let clock = Date.parse("2026-12-14T00:00:00Z");
    const now = vi.spyOn(Date, "now").mockImplementation(() => (clock += 2000)); // a slow store: 2 s a look
    const runs: { orders: number; complete: boolean }[] = [];
    for (let i = 0; i < 8 && !flushOutbox.mock.calls.length; i++) {
      runs.push(await (await cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer c-1" } }))).json());
    }
    now.mockRestore();
    expect(runs[0].complete).toBe(false); // the first run couldn't get through 450 orders
    expect(runs.length).toBeGreaterThan(1);
    expect(flushOutbox).toHaveBeenCalledWith(id); // the oldest order was reached by a later run
    expect(runs.reduce((a, r) => a + r.orders, 0)).toBeLessThanOrEqual(450 + 120); // each run picks up where the last stopped
    // With time to spare, a run goes round: from where the last one stopped to the end, then the newest orders.
    flushOutbox.mockClear();
    const full = await (await cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer c-1" } }))).json();
    expect(full).toMatchObject({ orders: 450, complete: true });
    expect(await kv.kv().get("cron:paid-cursor")).toBe("0");
  });
  it("the daily worker retries copying a paid order's files until it has worked (Codex review, stage 3 round 2)", async () => {
    const { cron, orders, kv } = await load({ CRON_SECRET: "c-1" });
    const { id } = await orders.orderForDraft("0123456789abcdef0123", content, "v1");
    const { id: done } = await orders.orderForDraft("fedcba9876543210fedc", content, "v1");
    await orders.updateOrder(id, (o) => ({ ...o, status: "paid" }));
    await orders.updateOrder(done, (o) => ({ ...o, status: "paid", filesSecuredAt: "2026-12-13T00:00:00.000Z" }));
    await kv.kv().set("orders:paid", JSON.stringify([id, done]));
    secureOrderFiles.mockClear();
    await cron.GET(new Request("https://site.test/api/cron", { headers: { authorization: "Bearer c-1" } }));
    expect(secureOrderFiles.mock.calls).toEqual([[id]]);
  });
  it("the desk pages through paid orders, and can show every checkout", async () => {
    const { desk, studio, orders, kv } = await load({ STUDIO_KEY: "k-123" });
    const cookie = `tmm_studio=${studio.studioToken("k-123")}`;
    const { id } = await orders.orderForDraft("0123456789abcdef0123", content, "v1");
    const ids = Array.from({ length: 149 }, (_, i) => `ord_${(i + 1).toString(16).padStart(20, "0")}`);
    await kv.kv().set("orders:paid", JSON.stringify([id, ...ids]));
    const page = async (q: string) => (await desk.GET(new Request(`https://site.test/api/studio/orders${q}`, { headers: { cookie } }))).json();
    const first = await page("");
    expect(first).toMatchObject({ total: 150, next: 100 });
    expect(first.orders[0].id).toBe(id);
    expect(await page("?offset=100")).toMatchObject({ total: 150, next: null });
    expect(await page("?view=all")).toMatchObject({ total: 1, next: null });
  });
});
