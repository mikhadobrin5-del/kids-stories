import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryKv } from "@/lib/kv";

type CreateArgs = [Record<string, unknown>, { idempotencyKey: string }];
const create = vi.fn(async (params: Record<string, unknown>, opts: { idempotencyKey: string }) => {
  void params;
  return { id: `cs_test_${opts.idempotencyKey}`, url: `https://checkout.stripe.test/${opts.idempotencyKey}`, expires_at: Math.floor(Date.now() / 1000) + 1800 };
});
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ checkout: { sessions: { create } } }),
  siteUrl: () => "https://site.test",
}));

const order = {
  draftId: "0123456789abcdef0123",
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  relationship: "Dad",
  age: 3,
  email: "parent@site.test",
  consent: true,
  consentVersion: "2026-12-13",
  photoRefs: ["https://v3.fal.media/files/photo-zz.jpg"],
  look: "toon",
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg"],
};

const OPEN = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_x",
  KV_REST_API_URL: "https://kv.test",
  KV_REST_API_TOKEN: "t",
  NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test",
};

let ip = 0;
const post = (body: unknown) =>
  new Request("https://site.test/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.1.0.${++ip}` },
    body: JSON.stringify(body),
  });

async function route(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  (await import("@/lib/kv")).setKvForTests(new MemoryKv());
  return {
    POST: (await import("@/app/api/checkout/route")).POST,
    orders: await import("@/lib/orders"),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  create.mockClear();
});

describe("checkout while sales are closed (task 01)", () => {
  const closed: [string, Record<string, string>, string][] = [
    ["no Stripe key", { ...OPEN, STRIPE_SECRET_KEY: "" }, "payments_off"],
    ["no webhook secret", { ...OPEN, STRIPE_WEBHOOK_SECRET: "" }, "payments_off"],
    ["no shared order store", { ...OPEN, KV_REST_API_URL: "" }, "payments_off"],
    ["a placeholder support address", { ...OPEN, NEXT_PUBLIC_SUPPORT_EMAIL: "hello@example.com" }, "payments_off"],
    ["the kill switch", { ...OPEN, SALES_PAUSED: "1" }, "paused"],
  ];
  for (const [why, env, code] of closed) {
    it(`creates no payment with ${why}`, async () => {
      const { POST } = await route(env);
      const r = await POST(post(order));
      expect(r.status).toBe(503);
      expect((await r.json()).code).toBe(code);
      expect(create).not.toHaveBeenCalled();
    });
  }
});

describe("checkout when open (tasks 03, 04)", () => {
  it("refuses the pack while it is off, and missing consent", async () => {
    const { POST } = await route(OPEN);
    expect((await POST(post({ ...order, offer: "pack3" }))).status).toBe(400);
    expect((await POST(post({ ...order, consent: false }))).status).toBe(400);
    expect((await POST(post({ ...order, consentVersion: "old" }))).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("sells at the catalogue price and sends Stripe no child data", async () => {
    const { POST } = await route(OPEN);
    const r = await POST(post(order));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.orderId).toMatch(/^ord_/);
    const [params, opts] = create.mock.calls[0] as unknown as CreateArgs;
    expect(params).toMatchObject({ mode: "payment", client_reference_id: body.orderId, metadata: { order_id: body.orderId, offer: "single" } });
    expect((params.line_items as { price_data: object }[])[0].price_data).toMatchObject({ unit_amount: 3900, currency: "usd" });
    const sent = JSON.stringify(params);
    for (const secret of ["Zorbalina", "photo-zz", "fal.media", "Dad"]) expect(sent).not.toContain(secret);
    expect(params.allow_promotion_codes).toBeUndefined();
    expect(opts.idempotencyKey).toBe(`checkout:${body.orderId}:1`);
  });

  it("a second click reuses the open session instead of creating another", async () => {
    const { POST } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    const b = await (await POST(post(order))).json();
    expect(b.url).toBe(a.url);
    expect(b.orderId).toBe(a.orderId);
    expect(create).toHaveBeenCalledOnce();
  });

  it("simultaneous clicks share one order and one idempotency key (so Stripe returns one session)", async () => {
    const { POST } = await route(OPEN);
    const all = await Promise.all([1, 2, 3].map(async () => (await POST(post(order))).json()));
    expect(new Set(all.map((x) => x.orderId)).size).toBe(1);
    const keys = new Set((create.mock.calls as unknown as CreateArgs[]).map(([, o]) => o.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(new Set(all.map((x) => x.url)).size).toBe(1);
  });

  it("opens a new session (new key) once the old one has expired", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await orders.updateOrder(a.orderId, (o) => ({ ...o, stripe: { ...o.stripe, expiresAt: Math.floor(Date.now() / 1000) - 1 } }));
    const b = await (await POST(post(order))).json();
    expect(b.url).not.toBe(a.url);
    expect((create.mock.calls[1] as unknown as CreateArgs)[1].idempotencyKey).toBe(`checkout:${a.orderId}:2`);
  });

  it("sends an already paid order to its status page, never to a second payment", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await orders.transition(a.orderId, ["checkout"], "paid", "test");
    const b = await (await POST(post(order))).json();
    expect(b).toMatchObject({ orderId: a.orderId, status: "paid", url: `/success?order=${a.orderId}` });
    expect(create).toHaveBeenCalledOnce();
  });
});
