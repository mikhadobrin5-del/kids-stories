import { describe, expect, it } from "vitest";
import { liveMode, sales } from "@/lib/sales";

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;
const OPEN = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_WEBHOOK_SECRET: "whsec_x", KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "t" };
const support = "help@thatsme.test";

describe("sales gate (tasks 01, 04)", () => {
  it("is closed without Stripe", () => {
    expect(sales(env({}), support)).toEqual({ open: false, reason: "no_payments" });
  });
  it("is closed without a webhook secret: payments could never be confirmed", () => {
    expect(sales(env({ ...OPEN, STRIPE_WEBHOOK_SECRET: "" }), support)).toEqual({ open: false, reason: "no_webhook" });
  });
  it("is closed without the shared order store", () => {
    expect(sales(env({ ...OPEN, KV_REST_API_URL: "" }), support)).toEqual({ open: false, reason: "no_store" });
    expect(sales(env({ ...OPEN, KV_REST_API_URL: "", UPSTASH_REDIS_REST_URL: "https://kv.test" }), support)).toEqual({ open: true });
  });
  it("is closed with a store URL but no token: orders would silently stay in one server's memory", () => {
    expect(sales(env({ ...OPEN, KV_REST_API_TOKEN: "" }), support)).toEqual({ open: false, reason: "no_store" });
    const upstash = { ...OPEN, KV_REST_API_URL: "", KV_REST_API_TOKEN: "", UPSTASH_REDIS_REST_URL: "https://kv.test" };
    expect(sales(env(upstash), support)).toEqual({ open: false, reason: "no_store" });
    expect(sales(env({ ...upstash, UPSTASH_REDIS_REST_TOKEN: "t" }), support)).toEqual({ open: true });
  });
  it("is closed without a real support address", () => {
    expect(sales(env(OPEN), null)).toEqual({ open: false, reason: "no_support" });
  });
  it("can be paused with a kill switch", () => {
    expect(sales(env({ ...OPEN, SALES_PAUSED: "1" }), support)).toEqual({ open: false, reason: "paused" });
  });
  it("opens when everything is in place", () => {
    expect(sales(env(OPEN), support)).toEqual({ open: true });
  });
  it("takes real money only with private storage for the movies (task 06)", () => {
    const live = { ...OPEN, STRIPE_SECRET_KEY: "sk_live_x" };
    expect(sales(env(live), support)).toEqual({ open: false, reason: "no_private_storage" });
    const b2 = { B2_KEY_ID: "k", B2_APPLICATION_KEY: "s", B2_BUCKET: "b", B2_ENDPOINT: "s3.us-east-005.backblazeb2.com" };
    expect(sales(env({ ...live, ...b2 }), support)).toEqual({ open: true });
    expect(sales(env(OPEN), support)).toEqual({ open: true }); // Sandbox: provider URLs are fine for testing
  });
  it("knows live keys from Sandbox keys", () => {
    expect(liveMode(env({ STRIPE_SECRET_KEY: "sk_test_x" }))).toBe(false);
    expect(liveMode(env({ STRIPE_SECRET_KEY: "rk_live_x" }))).toBe(true);
  });
});
