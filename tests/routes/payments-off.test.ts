import { describe, expect, it } from "vitest";
import { POST as checkout } from "@/app/api/checkout/route";
import { POST as webhook } from "@/app/api/stripe/webhook/route";

// Baseline: with no Stripe keys (the live site today) no payment can be created.
describe("payments switched off", () => {
  it("checkout answers payments_off and creates nothing", async () => {
    const r = await checkout(new Request("https://site.test/api/checkout", { method: "POST", body: "{}" }));
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("payments_off");
  });
  it("webhook refuses to run without a signing secret", async () => {
    const r = await webhook(new Request("https://site.test/api/stripe/webhook", { method: "POST", body: "{}" }));
    expect(r.status).toBe(500);
  });
});
