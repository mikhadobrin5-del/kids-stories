import { afterEach, describe, expect, it, vi } from "vitest";

const create = vi.fn(async () => ({ id: "cs_test_1", url: "https://checkout.stripe.test/c/1" }));
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ checkout: { sessions: { create } } }),
  siteUrl: () => "https://site.test",
}));

const order = {
  story: "dino-valley",
  offer: "single",
  childName: "Kid",
  relationship: "Dad",
  age: 3,
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  look: "toon",
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg"],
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
  return (await import("@/app/api/checkout/route")).POST;
}

afterEach(() => {
  vi.unstubAllEnvs();
  create.mockClear();
});

describe("checkout while sales are closed (task 01)", () => {
  it("creates no payment without Stripe", async () => {
    const POST = await route({ NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test" });
    const r = await POST(post(order));
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("payments_off");
    expect(create).not.toHaveBeenCalled();
  });
  it("creates no payment without a real support address, even with Stripe", async () => {
    const POST = await route({ STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_SUPPORT_EMAIL: "hello@example.com" });
    expect((await POST(post(order))).status).toBe(503);
    expect(create).not.toHaveBeenCalled();
  });
  it("creates no payment while paused", async () => {
    const POST = await route({ STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test", SALES_PAUSED: "1" });
    const r = await POST(post(order));
    expect((await r.json()).code).toBe("paused");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("checkout when open (task 03)", () => {
  it("refuses the pack while it is off", async () => {
    const POST = await route({ STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test" });
    const r = await POST(post({ ...order, offer: "pack3" }));
    expect(r.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
  it("sells the single movie at the catalogue price", async () => {
    const POST = await route({ STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test" });
    const r = await POST(post(order));
    expect(r.status).toBe(200);
    expect(create).toHaveBeenCalledOnce();
    const args = (create.mock.calls[0] as unknown as [{ line_items: { price_data: { unit_amount: number; currency: string } }[] }])[0];
    expect(args.line_items[0].price_data).toMatchObject({ unit_amount: 3900, currency: "usd" });
  });
});
