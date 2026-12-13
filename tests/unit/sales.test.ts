import { describe, expect, it } from "vitest";
import { sales } from "@/lib/sales";

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;

describe("sales gate (task 01)", () => {
  it("is closed without Stripe", () => {
    expect(sales(env({}), "help@thatsme.test")).toEqual({ open: false, reason: "no_payments" });
  });
  it("is closed without a real support address", () => {
    expect(sales(env({ STRIPE_SECRET_KEY: "sk_test_x" }), null)).toEqual({ open: false, reason: "no_support" });
  });
  it("can be paused with a kill switch", () => {
    expect(sales(env({ STRIPE_SECRET_KEY: "sk_test_x", SALES_PAUSED: "1" }), "help@thatsme.test")).toEqual({ open: false, reason: "paused" });
  });
  it("opens when payments and support are in place", () => {
    expect(sales(env({ STRIPE_SECRET_KEY: "sk_test_x" }), "help@thatsme.test")).toEqual({ open: true });
  });
});
