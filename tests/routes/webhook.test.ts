import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Kv, MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, orderForDraft } from "@/lib/orders";

const { notifyPaid } = vi.hoisted(() => ({ notifyPaid: vi.fn(async () => undefined) }));
vi.mock("@/lib/fulfil", () => ({ notifyPaid }));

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
  notifyPaid.mockClear();
});

const status = async () => (await getOrder(orderId))?.status;
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("Stripe webhook (task 04, Q05)", () => {
  it("rejects a bad signature", async () => {
    const r = await send(event("checkout.session.completed", session()), "whsec_wrong");
    expect(r.status).toBe(400);
    expect(await status()).toBe("checkout");
  });

  it("pays the order once, sets the deadline and notifies once", async () => {
    const r = await send(event("checkout.session.completed", session()));
    expect(r.status).toBe(200);
    await flush();
    const o = await getOrder(orderId);
    expect(o?.status).toBe("paid");
    expect(o?.stripe.paymentIntent).toBe("pi_1");
    expect(Date.parse(o!.dueAt!) - Date.parse(o!.paidAt!)).toBe(48 * 3600_000);
    expect(notifyPaid).toHaveBeenCalledOnce();
  });

  it("a repeated event is a no-op", async () => {
    const e = event("checkout.session.completed", session());
    await send(e);
    const again = await send(e);
    expect(await again.json()).toMatchObject({ duplicate: true });
    await flush();
    expect(notifyPaid).toHaveBeenCalledOnce();
  });

  it("two different events for the same payment pay it once (dedupe by order, not only by event)", async () => {
    await send(event("checkout.session.completed", session()));
    await send(event("checkout.session.async_payment_succeeded", session()));
    await flush();
    expect(notifyPaid).toHaveBeenCalledOnce();
    expect((await getOrder(orderId))?.history.filter((h) => h.status === "paid")).toHaveLength(1);
  });

  it("simultaneous deliveries of the same payment pay it once", async () => {
    await Promise.all([1, 2, 3, 4].map(() => send(event("checkout.session.completed", session()))));
    await flush();
    expect(notifyPaid).toHaveBeenCalledOnce();
  });

  it("an unpaid completed session waits for the bank, then succeeds", async () => {
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("payment_pending");
    expect(notifyPaid).not.toHaveBeenCalled();
    await send(event("checkout.session.async_payment_succeeded", session({ payment_status: "paid" })));
    expect(await status()).toBe("paid");
  });

  it("an unpaid completed session that fails never goes into production", async () => {
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    await send(event("checkout.session.async_payment_failed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("payment_failed");
    await flush();
    expect(notifyPaid).not.toHaveBeenCalled();
  });

  it("out of order: success first, then the older 'completed, unpaid' event, stays paid", async () => {
    await send(event("checkout.session.async_payment_succeeded", session()));
    await send(event("checkout.session.completed", session({ payment_status: "unpaid" })));
    expect(await status()).toBe("paid");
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
    const { updateOrder } = await import("@/lib/orders");
    await updateOrder(orderId, (o) => ({ ...o, stripe: { ...o.stripe, sessionId: "cs_test_1", sessionUrl: "https://x", expiresAt: 9 } }));
    await send(event("checkout.session.expired", session({ payment_status: "unpaid" })));
    const o = await getOrder(orderId);
    expect(o?.status).toBe("checkout");
    expect(o?.stripe.sessionUrl).toBe("");
  });

  it("answers 500 when the store fails, and the retry then succeeds", async () => {
    const e = event("checkout.session.completed", session());
    const failing: Kv = { ...store, shared: true, get: () => Promise.reject(new Error("down")) } as unknown as Kv;
    setKvForTests({ shared: true, get: (k: string) => (k.startsWith("stripe-event:") ? store.get(k) : failing.get(k)), set: store.set.bind(store), incrBy: store.incrBy.bind(store), del: store.del.bind(store), cas: store.cas.bind(store) });
    const r = await send(e);
    expect(r.status).toBe(500);
    setKvForTests(store);
    const retry = await send(e);
    expect(retry.status).toBe(200);
    expect(await status()).toBe("paid");
  });
});
