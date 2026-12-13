import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryKv } from "@/lib/kv";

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
  };
}
afterEach(() => vi.unstubAllEnvs());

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
    expect(await ok.json()).toEqual({ orders: [] });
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
    expect(await ok.json()).toEqual({ orders: 0, advanced: 0, emails: 0 });
  });
});
