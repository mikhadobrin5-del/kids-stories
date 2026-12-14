import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, orderForDraft } from "@/lib/orders";

// Task 08: anonymous analytics and reconciliation with Stripe. Webhook events are signed with the real library;
// Stripe's lists (charges, refunds) are fakes.

const lists = vi.hoisted(() => ({ charges: [] as Record<string, unknown>[], refunds: [] as Record<string, unknown>[], pis: {} as Record<string, Record<string, string>>, charged: {} as Record<string, number> }));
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
      paymentIntents: { retrieve: async (pi: string) => ({ id: pi, metadata: lists.pis[pi] ?? {}, latest_charge: lists.charged[pi] ? { id: `ch_${pi}`, created: lists.charged[pi] } : null }) },
      checkout: { sessions: {} },
    }),
  };
});

import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { GET as report } from "@/app/api/studio/report/route";
import { dayReport, funnelId, reconcile, trackRefund, trackRefundFailed, trackSpend } from "@/lib/analytics";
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
  lists.pis = {};
  lists.charged = {};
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
    await trackSpend("avatar", 4, { draftId: DRAFT });
    const r = await dayReport(new Date().toISOString().slice(0, 10), "test");
    expect(r.costCents).toMatchObject({ scenes: 16, avatar: 4 });
    expect(r.totalCostCents).toBe(20);
    expect(r.funnels.preview).toBe(1); // one funnel, however many calls
  });

  it("counts a payment once per paying session, links the preview spend to it, keeps test and live apart", async () => {
    await trackSpend("scenes", 24, { draftId: DRAFT, at: T });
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

  it("a refund whose failure is handled before its success is never counted (Codex review, stage 4 round 18)", async () => {
    // Both events at once: the failure's handler reaches analytics first, the success's handler after it.
    const r = { id: "re_race", amountCents: 3900, currency: "usd", at: T, mode: "test" as const };
    await trackRefundFailed(r);
    await trackRefund({ ...r, draftId: DRAFT, full: true });
    await trackRefundFailed(r); // a retried failure event changes nothing
    let day = await dayReport(DAY, "test");
    expect(day.money.usd).toMatchObject({ refundedCents: 0, refunds: 0 });
    expect(day.funnels.refunded).toBe(0);
    // The usual order still works: counted when it succeeds, taken back once when it fails later.
    const later = { ...r, id: "re_later" };
    await trackRefund({ ...later, draftId: DRAFT, full: true });
    expect((await dayReport(DAY, "test")).money.usd).toMatchObject({ refundedCents: 3900, refunds: 1 });
    await trackRefundFailed(later);
    await trackRefundFailed(later);
    day = await dayReport(DAY, "test");
    expect(day.money.usd).toMatchObject({ refundedCents: 0, refunds: 0 });
  });

  it("stores nothing that identifies a child or a parent", async () => {
    await trackSpend("scenes", 24, { draftId: DRAFT, at: T });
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

  it("flags a payment whose webhook never arrived, and a currency we don't sell in (Codex review, stage 4)", async () => {
    await signed("checkout.session.completed", session());
    const { id: lost } = await orderForDraft("fedcba9876543210fedc", content, "v1"); // its checkout event never came
    lists.pis = { pi_cad: { order_id: lost }, pi_else: { order_id: "ord_not_ours" } };
    lists.charges.push(
      { id: "ch_1", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: { id: "pi_1", metadata: { order_id: id } }, created },
      // Not in our index: found by the order id on its PaymentIntent (expanded in the list, or fetched).
      { id: "ch_2", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: { id: "pi_lost", metadata: { order_id: lost } }, created },
      { id: "ch_3", paid: true, status: "succeeded", amount: 4900, currency: "cad", payment_intent: "pi_cad", created },
      { id: "ch_4", paid: true, status: "succeeded", amount: 999, currency: "usd", payment_intent: "pi_else", created }, // someone else's order id
    );
    const r = await reconcile(DAY);
    expect(r.match).toBe(false);
    expect(r.rows.find((x) => x.currency === "usd")).toMatchObject({ ours: { paidCents: 3900 }, stripe: { paidCents: 7800 }, match: false });
    expect(r.rows.find((x) => x.currency === "cad")).toMatchObject({ ours: { paidCents: 0 }, stripe: { paidCents: 4900 }, match: false });
  });

  it("a bank payment that succeeds a day later counts on its charge's day, like Stripe's list (Codex review, stage 4 round 22)", async () => {
    const charged = Math.floor(Date.parse("2026-12-12T23:00:00Z") / 1000); // the debit started the day before
    lists.charged = { pi_bank: charged };
    await signed("checkout.session.completed", session({ id: "cs_bank", payment_status: "unpaid", payment_intent: "pi_bank" }));
    await signed("checkout.session.async_payment_succeeded", session({ id: "cs_bank", payment_status: "paid", payment_intent: "pi_bank" })); // today (T)
    lists.charges.push({ id: "ch_pi_bank", paid: true, status: "succeeded", amount: 3900, currency: "usd", payment_intent: "pi_bank", created: charged });
    const before = await reconcile("2026-12-12");
    expect(before.rows[0]).toMatchObject({ ours: { paidCents: 3900 }, stripe: { paidCents: 3900 }, match: true });
    expect((await reconcile(DAY)).match).toBe(true); // nothing on the success day on either side
  });

  it("a payment or refund that couldn't be counted fails the event, and Stripe's retry counts it once (Codex review, stage 4)", async () => {
    // The first write of the payment counters and the first of the refund counters fail, as a Redis hiccup would.
    const failed = new Set<string>();
    const money = (k: string) => /^stats:test:[^:]+:(paid|refunded):/.exec(k)?.[1];
    const once = (k: string | undefined) => !!k && !failed.has(k) && !!failed.add(k);
    setKvForTests({
      shared: false,
      get: (k) => store.get(k),
      set: (k, v, o) => store.set(k, v, o),
      del: (k) => store.del(k),
      cas: (k, e, x) => store.cas(k, e, x),
      incrBy: (k, b, t) => (once(money(k)) ? Promise.reject(new Error("down")) : store.incrBy(k, b, t)),
      apply: (st) => (once(st.flatMap((x) => x.incr.map((i) => money(i.key))).find(Boolean)) ? Promise.reject(new Error("down")) : store.apply(st)),
    });
    const paid = JSON.stringify({ id: "evt_pay", object: "event", type: "checkout.session.completed", livemode: false, created: Math.floor(T / 1000), data: { object: session() } });
    const send = (payload: string) =>
      webhook(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signer.webhooks.generateTestHeaderString({ payload, secret: SECRET }) }, body: payload }));
    expect((await send(paid)).status).toBe(500); // not acknowledged: Stripe sends it again
    expect((await send(paid)).status).toBe(200);
    const refunded = JSON.stringify({ id: "evt_ref", object: "event", type: "refund.created", livemode: false, created: Math.floor(T / 1000), data: { object: refund() } });
    expect((await send(refunded)).status).toBe(500);
    expect((await send(refunded)).status).toBe(200);
    expect((await send(refunded)).status).toBe(200); // a third delivery (already handled) changes nothing
    expect((await dayReport(DAY, "test")).money.usd).toEqual({ paidCents: 3900, payments: 1, refundedCents: 3900, refunds: 1 });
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
