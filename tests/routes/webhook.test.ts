import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Kv, MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, listOrderIds, orderForDraft, updateOrder } from "@/lib/orders";
import { dayReport } from "@/lib/analytics";
import { requestOrderLinks } from "@/lib/lookup";

const { flushOutbox } = vi.hoisted(() => ({ flushOutbox: vi.fn(async () => 0) }));
vi.mock("@/lib/fulfil", () => ({ flushOutbox }));
const { secureOrderFiles } = vi.hoisted(() => ({ secureOrderFiles: vi.fn(async () => undefined) }));
vi.mock("@/lib/privacy", () => ({ secureOrderFiles }));
// The real library (signatures), with Stripe's API faked: a payment's charge time comes from its PaymentIntent.
vi.mock("@/lib/stripe", async () => {
  const { default: Real } = await import("stripe");
  const real = new Real("sk_test_x");
  return { stripe: () => ({ webhooks: real.webhooks, paymentIntents: { retrieve: async (pi: string) => ({ id: pi, metadata: {}, latest_charge: null }) } }) };
});

import { POST } from "@/app/api/stripe/webhook/route";

const SECRET = "whsec_test_secret";
const signer = new Stripe("sk_test_x");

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

let n = 0;
function event(type: string, session: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { id: `evt_${++n}`, object: "event", type, livemode: false, created: 1, data: { object: { object: "checkout.session", ...session } }, ...extra };
}

function send(evt: object, secret = SECRET) {
  const payload = JSON.stringify(evt);
  const header = signer.webhooks.generateTestHeaderString({ payload, secret });
  return POST(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body: payload }));
}

let orderId = "";
const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_test_1",
  mode: "payment",
  amount_total: 3900,
  currency: "usd",
  payment_status: "paid",
  payment_intent: "pi_1",
  livemode: false,
  metadata: { order_id: orderId },
  client_reference_id: orderId,
  ...over,
});

let store: MemoryKv;
beforeEach(async () => {
  store = new MemoryKv();
  setKvForTests(store);
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  orderId = (await orderForDraft("0123456789abcdef0123", content, "v1")).id;
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  flushOutbox.mockClear();
  secureOrderFiles.mockClear();
});

const status = async () => (await getOrder(orderId))?.status;
/** Emails the order owes: they are written with the "paid" change itself. */
const owed = async () => (await getOrder(orderId))?.outbox.map((x) => x.kind) ?? [];
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Stripe webhook (task 04, Q05)", () => {
  it("rejects a bad signature", async () => {
    const r = await send(event("checkout.session.completed", session()), "whsec_wrong");
    expect(r.status).toBe(400);
    expect(await status()).toBe("checkout");
  });

  it("pays the order once, sets the deadline and owes the two emails, then sends them after the response", async () => {
    const r = await send(event("checkout.session.completed", session()));
    expect(r.status).toBe(200);
    await flush();
    const o = await getOrder(orderId);
    expect(o?.status).toBe("paid");
    expect(o?.stripe).toMatchObject({ paymentIntent: "pi_1", paidSession: "cs_test_1" });
    expect(Date.parse(o!.dueAt!) - Date.parse(o!.paidAt!)).toBe(48 * 3600_000);
    expect(await owed()).toEqual(["studio-new-order", "customer-paid"]);
    expect(flushOutbox).toHaveBeenCalledWith(orderId);
    expect(await requestOrderLinks("parent@site.test")).toEqual([orderId]); // "Find my order" knows it (task 09)
  });

  it("lists the paid order for the worker and the desk; if that fails, Stripe retries until it is listed (Codex review, stage 3)", async () => {
    const e = event("checkout.session.completed", session());
    setKvForTests({
      shared: true,
      get: (k: string) => store.get(k),
      set: store.set.bind(store),
      incrBy: store.incrBy.bind(store),
      del: store.del.bind(store),
      cas: (k: string, x: string | null, y: string) => (k === "orders:paid" ? Promise.reject(new Error("down")) : store.cas(k, x, y)),
      apply: store.apply.bind(store),
    });
    expect((await send(e)).status).toBe(500);
    expect(await status()).toBe("paid"); // the payment itself is recorded
    setKvForTests(store);
    expect((await send(e)).status).toBe(200);
    expect((await listOrderIds("paid")).ids).toEqual([orderId]);
  });

  it("moves the order's files into its own folder after payment, and tries again on every paid event (task 06)", async () => {
    secureOrderFiles.mockRejectedValueOnce(new Error("B2 down")); // the first copy fails
    await send(event("checkout.session.completed", session()));
    await flush();
    // Stripe's next event for the same payment (or a retry) finds the order already paid and still tries again;
    // once the copy has worked, the call is a no-op (filesSecuredAt, see tests/unit/privacy.test.ts).
    await send(event("checkout.session.async_payment_succeeded", session()));
    await flush();
    expect(secureOrderFiles).toHaveBeenCalledTimes(2);
    expect(secureOrderFiles).toHaveBeenLastCalledWith(orderId);
  });

  it("a failure to move the files doesn't fail the payment, and the emails still go (task 06)", async () => {
    secureOrderFiles.mockRejectedValueOnce(new Error("B2 down"));
    const r = await send(event("checkout.session.completed", session()));
    await flush();
    expect(r.status).toBe(200);
    expect(await status()).toBe("paid");
    expect(flushOutbox).toHaveBeenCalledWith(orderId);
  });

  it("a payment that lands after the family's data was erased is flagged for a refund (task 06)", async () => {
    await updateOrder(orderId, (o) => ({ ...o, erasedAt: "2026-12-13T00:00:00.000Z" }));
    await send(event("checkout.session.completed", session()));
    const o = await getOrder(orderId);
    expect(o?.status).toBe("paid");
    expect(o?.history.at(-1)?.note).toBe("PAID AFTER ERASE: refund it");
  });

  it("a repeated event is a no-op", async () => {
    const e = event("checkout.session.completed", session());
    await send(e);
    const again = await send(e);
    expect(await again.json()).toMatchObject({ duplicate: true });
    expect(await owed()).toEqual(["studio-new-order", "customer-paid"]);
  });

  it("two different events for the same payment pay it once (dedupe by order, not only by event)", async () => {
    await send(event("checkout.session.completed", session()));
    await send(event("checkout.session.async_payment_succeeded", session()));
    expect(await owed()).toEqual(["studio-new-order", "customer-paid"]);
    expect((await getOrder(orderId))?.history.filter((h) => h.status === "paid")).toHaveLength(1);
  });

  it("simultaneous deliveries of the same payment pay it once", async () => {
    await Promise.all([1, 2, 3, 4].map(() => send(event("checkout.session.completed", session()))));
    expect(await owed()).toEqual(["studio-new-order", "customer-paid"]);
  });

  it("an unpaid completed session waits for the bank, then succeeds", async () => {
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("payment_pending");
    expect(await owed()).toEqual([]);
    await send(event("checkout.session.async_payment_succeeded", session({ payment_status: "paid" })));
    expect(await status()).toBe("paid");
  });

  it("an unpaid completed session that fails never goes into production", async () => {
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    await send(event("checkout.session.async_payment_failed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("payment_failed");
    expect(await owed()).toEqual([]);
  });

  it("a failed session is forgotten, so the next checkout opens a fresh one (Codex review, stage 2 round 2)", async () => {
    await updateOrder(orderId, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_test_1", sessionUrl: "https://x", expiresAt: 9e9 } }));
    await send(event("checkout.session.async_payment_failed", session({ payment_status: "unpaid" })));
    const o = await getOrder(orderId);
    expect(o?.stripe).toMatchObject({ sessionId: "", sessionUrl: "", failedSessions: ["cs_test_1"] });
  });

  it("failure first, then the older 'completed, unpaid' event: stays failed so the family can pay again (Codex review, stage 2)", async () => {
    await send(event("checkout.session.async_payment_failed", session({ payment_status: "unpaid" })));
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("payment_failed");
    // A new session for the same order can still become pending.
    await send(event("checkout.session.completed", session({ id: "cs_test_2", payment_status: "unpaid" })));
    expect(await status()).toBe("payment_pending");
  });

  it("a second session that also took money is flagged for a refund, once (Codex review, stage 2)", async () => {
    await send(event("checkout.session.completed", session()));
    await send(event("checkout.session.completed", session({ id: "cs_test_other" })));
    await send(event("checkout.session.async_payment_succeeded", session({ id: "cs_test_other" })));
    const o = await getOrder(orderId);
    expect(o?.stripe.paidSession).toBe("cs_test_1");
    expect(o?.stripe.duplicates).toEqual(["cs_test_other"]);
    expect(await owed()).toEqual(["studio-new-order", "customer-paid", "studio-duplicate-payment"]);
    expect(o?.history.filter((h) => h.note.startsWith("DUPLICATE"))).toHaveLength(1);
  });

  it("out of order: success first, then the older 'completed, unpaid' event, stays paid", async () => {
    await send(event("checkout.session.async_payment_succeeded", session()));
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("paid");
  });

  // Q05: every delivery order of a bank payment's events, each delivered twice, plus an old session expiring.
  const orders = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest])));
  it("any order and any repeat of the events gives exactly one paid order, listed and counted once (Q05)", async () => {
    for (const seq of orders(["completed", "succeeded", "expired-old"])) {
      setKvForTests(new MemoryKv());
      orderId = (await orderForDraft(crypto.randomUUID(), content, "v1")).id;
      await updateOrder(orderId, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_bank" } }));
      const evts = {
        completed: event("checkout.session.completed", session({ id: "cs_bank", payment_status: "unpaid" })),
        succeeded: event("checkout.session.async_payment_succeeded", session({ id: "cs_bank" })),
        "expired-old": event("checkout.session.expired", session({ id: "cs_old", payment_status: "unpaid" })),
      };
      for (const k of [...seq, ...seq.toReversed()]) expect((await send(evts[k as keyof typeof evts])).status, seq.join(" → ")).toBe(200);
      const o = (await getOrder(orderId))!;
      expect(o.status, seq.join(" → ")).toBe("paid");
      expect(o.outbox.map((x) => x.kind)).toEqual(["studio-new-order", "customer-paid"]);
      expect(o.stripe.duplicates).toEqual([]);
      expect((await listOrderIds("paid")).ids).toEqual([orderId]);
      expect((await dayReport("1970-01-01", "test")).money.usd).toMatchObject({ paidCents: 3900, payments: 1 });
    }
  });

  it("a bank payment that fails, in any order of its events, never goes into production (Q05)", async () => {
    for (const seq of orders(["completed", "failed", "expired-old"])) {
      setKvForTests(new MemoryKv());
      orderId = (await orderForDraft(crypto.randomUUID(), content, "v1")).id;
      const evts = {
        completed: event("checkout.session.completed", session({ id: "cs_bank", payment_status: "unpaid" })),
        failed: event("checkout.session.async_payment_failed", session({ id: "cs_bank", payment_status: "unpaid" })),
        "expired-old": event("checkout.session.expired", session({ id: "cs_old", payment_status: "unpaid" })),
      };
      for (const k of [...seq, ...seq]) expect((await send(evts[k as keyof typeof evts])).status).toBe(200);
      expect(await status(), seq.join(" → ")).toBe("payment_failed");
      expect((await listOrderIds("paid")).ids).toEqual([]);
      expect((await dayReport("1970-01-01", "test")).money.usd.payments).toBe(0);
    }
  });

  it("ignores a session whose amount or currency doesn't match the order", async () => {
    const r = await send(event("checkout.session.completed", session({ amount_total: 100 })));
    expect((await r.json()).ignored).toMatch(/mismatch: amount/);
    await send(event("checkout.session.completed", session({ currency: "cad" })));
    expect(await status()).toBe("checkout");
  });

  it("ignores events from the other mode (live event with test keys)", async () => {
    const r = await send(event("checkout.session.completed", session(), { livemode: true }));
    expect(await r.json()).toMatchObject({ ignored: "other mode" });
    expect(await status()).toBe("checkout");
  });

  it("acknowledges sessions it doesn't know without retries", async () => {
    const r = await send(event("checkout.session.completed", session({ metadata: { order_id: "ord_00000000000000000000" }, client_reference_id: null })));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ignored: "unknown order" });
  });

  it("an expired session is forgotten so a new one can be opened", async () => {
    await updateOrder(orderId, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_test_1", sessionUrl: "https://x", expiresAt: 9 } }));
    await send(event("checkout.session.expired", session({ payment_status: "unpaid" })));
    const o = await getOrder(orderId);
    expect(o?.status).toBe("checkout");
    expect(o?.stripe.sessionUrl).toBe("");
  });

  it("answers 500 when the store fails, and the retry then succeeds", async () => {
    const e = event("checkout.session.completed", session());
    const failing: Kv = { ...store, shared: true, get: () => Promise.reject(new Error("down")) } as unknown as Kv;
    setKvForTests({ shared: true, get: (k: string) => (k.startsWith("stripe-event:") ? store.get(k) : failing.get(k)), set: store.set.bind(store), incrBy: store.incrBy.bind(store), del: store.del.bind(store), cas: store.cas.bind(store), apply: store.apply.bind(store) });
    const r = await send(e);
    expect(r.status).toBe(500);
    setKvForTests(store);
    const retry = await send(e);
    expect(retry.status).toBe(200);
    expect(await status()).toBe("paid");
  });
});
