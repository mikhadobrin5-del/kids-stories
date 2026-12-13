import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, orderForDraft } from "@/lib/orders";

// Task 08: anonymous analytics and reconciliation with Stripe. Webhook events are signed with the real library;
// Stripe's lists (charges, refunds) are fakes.

const lists = vi.hoisted(() => ({ charges: [] as Record<string, unknown>[], refunds: [] as Record<string, unknown>[] }));
vi.mock("@/lib/stripe", async () => {
  const { default: Real } = await import("stripe");
  const real = new Real("sk_test_x");
  async function* page(items: Record<string, unknown>[], created: { gte: number; lt: number }) {
    for (const x of items) if ((x.created as number) >= created.gte && (x.created as number) < created.lt) yield x;
  }
  return {
    stripe: () => ({
      webhooks: real.webhooks,
      charges: { list: (p: { created: { gte: number; lt: number } }) => page(lists.charges, p.created) },
      refunds: { list: (p: { created: { gte: number; lt: number } }) => page(lists.refunds, p.created), create: vi.fn() },
      checkout: { sessions: {} },
    }),
  };
});

import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { GET as report } from "@/app/api/studio/report/route";
import { dayReport, funnelId, reconcile, trackSpend } from "@/lib/analytics";
import { admit } from "@/lib/guard";

const SECRET = "whsec_test_secret";
const signer = new Stripe("sk_test_x");
const DRAFT = "0123456789abcdef0123";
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
const T = Date.parse("2026-12-13T12:00:00Z");
const DAY = "2026-12-13";

let store: MemoryKv;
let id = "";
let n = 0;
beforeEach(async () => {
  store = new MemoryKv();
  setKvForTests(store);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("STUDIO_KEY", "studio-key");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  lists.charges.length = 0;
  lists.refunds.length = 0;
  id = (await orderForDraft(DRAFT, content, "v1")).id;
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function signed(type: string, object: Record<string, unknown>, livemode = false) {
  const payload = JSON.stringify({ id: `evt_${++n}`, object: "event", type, livemode, created: Math.floor(T / 1000), data: { object } });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return webhook(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body: payload }));
}
const session = (over: Record<string, unknown> = {}) => ({
  object: "checkout.session",
  id: "cs_test_1",
  mode: "payment",
  amount_total: 3900,
  currency: "usd",
  payment_status: "paid",
  payment_intent: "pi_1",
  livemode: false,
  metadata: { order_id: id },
  client_reference_id: id,
  ...over,
});
const refund = (over: Record<string, unknown> = {}) => ({
  object: "refund",
  id: "re_1",
  amount: 3900,
  currency: "usd",
  status: "succeeded",
  payment_intent: "pi_1",
  created: Math.floor(T / 1000) + 60,
  metadata: { order_id: id },
  ...over,
});

describe("anonymous analytics (task 08)", () => {
  it("counts a preview's spend per endpoint and per funnel, minus what was given back", async () => {
    const req = new Request("https://site.test/api/preview/scenes", { method: "POST", headers: { origin: "https://site.test", host: "site.test", "x-draft": DRAFT } });
    const ticket = await admit(req, "scenes", "free", 24);
    if (ticket.refused) throw new Error("refused");
    await ticket.giveBack(8); // two of six scenes never reached fal
    await trackSpend("avatar", 4, DRAFT);
    const r = await dayReport(new Date().toISOString().slice(0, 10), "test");
    expect(r.costCents).toMatchObject({ scenes: 16, avatar: 4 });
    expect(r.totalCostCents).toBe(20);
    expect(r.funnels.preview).toBe(1); // one funnel, however many calls
  });

  it("counts a payment once per paying session, links the preview spend to it, keeps test and live apart", async () => {
    await trackSpend("scenes", 24, DRAFT, T);
    await signed("checkout.session.completed", session());
    await signed("checkout.session.completed", session()); // Stripe retries: not counted again
    let r = await dayReport(DAY, "test");
    expect(r.money.usd).toEqual({ paidCents: 3900, payments: 1, refundedCents: 0, refunds: 0 });
    expect(r.funnels.paid).toBe(1);
    expect(r.paidFunnelCostCents).toBe(24);
    await signed("checkout.session.completed", session({ id: "cs_test_2", payment_intent: "pi_2" })); // paid twice
    r = await dayReport(DAY, "test");
    expect(r.money.usd).toMatchObject({ paidCents: 7800, payments: 2 }); // Stripe has both payments
    expect(r.funnels.paid).toBe(1);
    expect((await dayReport(DAY, "live")).money.usd.paidCents).toBe(0); // test money never shows as live
  });

  it("counts a refund once, and a duplicate payment's refund doesn't refund the movie", async () => {
    await signed("checkout.session.completed", session());
    await signed("checkout.session.completed", session({ id: "cs_test_2", payment_intent: "pi_2" }));
    await signed("refund.created", refund({ id: "re_dup", payment_intent: "pi_2", metadata: {} }));
    await signed("refund.updated", refund({ id: "re_dup", payment_intent: "pi_2", metadata: {} }));
    const r = await dayReport(DAY, "test");
    expect(r.money.usd).toMatchObject({ refundedCents: 3900, refunds: 1 });
    const { getOrder } = await import("@/lib/orders");
    const o = (await getOrder(id))!;
    expect(o.status).toBe("paid"); // the movie is still owed
    expect(o.refunds).toEqual([expect.objectContaining({ id: "re_dup", duplicate: true })]);
  });

  it("stores nothing that identifies a child or a parent", async () => {
    await trackSpend("scenes", 24, DRAFT, T);
    await signed("checkout.session.completed", session());
    await signed("refund.created", refund());
    const entries = [...(store as unknown as { data: Map<string, { value: string }> }).data.entries()].filter(([k]) => /^(stats|funnel|counted):/.test(k));
    expect(entries.length).toBeGreaterThan(5);
    const text = JSON.stringify(entries);
    for (const secret of ["Zorbalina", "parent@site.test", DRAFT, id, "fal.media"]) expect(text).not.toContain(secret);
    expect(text).toContain(funnelId(DRAFT)); // the keyed hash links the funnel instead
  });
});

describe("reconciliation with Stripe (task 08)", () => {
  const created = Math.floor(T / 1000);
  it("matches Stripe's charges and refunds of our orders for the day, per currency", async () => {
    await signed("checkout.session.completed", session());
    await signed("refund.created", refund({ amount: 1000, id: "re_part" }));
    lists.charges.push(
      { id: "ch_1", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: "pi_1", created },
      { id: "ch_other", paid: true, status: "succeeded", amount: 5000, currency: "usd", payment_intent: "pi_not_ours", created }, // another product
      { id: "ch_failed", paid: false, status: "failed", amount: 3900, currency: "usd", payment_intent: "pi_1", created },
    );
    lists.refunds.push({ id: "re_part", status: "succeeded", amount: 1000, currency: "usd", payment_intent: "pi_1", created: created + 60 });
    const r = await reconcile(DAY);
    expect(r).toMatchObject({ mode: "test", match: true });
    expect(r.rows).toEqual([{ currency: "usd", ours: { paidCents: 3900, refundedCents: 1000 }, stripe: { paidCents: 3900, refundedCents: 1000 }, match: true }]);
  });

  it("flags a payment Stripe has and we never counted, and a currency we don't sell in", async () => {
    await signed("checkout.session.completed", session());
    const { indexPayment } = await import("@/lib/orders");
    await indexPayment("pi_lost", id); // e.g. a webhook that never arrived
    lists.charges.push(
      { id: "ch_1", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: "pi_1", created },
      { id: "ch_2", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: "pi_lost", created },
      { id: "ch_3", paid: true, status: "succeeded", amount: 4900, currency: "cad", payment_intent: "pi_lost", created },
    );
    const r = await reconcile(DAY);
    expect(r.match).toBe(false);
    expect(r.rows.find((x) => x.currency === "usd")).toMatchObject({ ours: { paidCents: 3900 }, stripe: { paidCents: 7800 }, match: false });
    expect(r.rows.find((x) => x.currency === "cad")).toMatchObject({ ours: { paidCents: 0 }, stripe: { paidCents: 4900 }, match: false });
  });

  it("the report endpoint needs the studio key", async () => {
    const get = (cookie = "") => report(new Request(`https://site.test/api/studio/report?day=${DAY}&reconcile=1`, { headers: cookie ? { cookie } : {} }));
    expect((await get()).status).toBe(401);
    const { studioToken } = await import("@/lib/studio");
    const ok = await get(`tmm_studio=${studioToken("studio-key")}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ report: { day: DAY, mode: "test" }, reconciliation: { match: true } });
  });
});
