import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, getOrder, indexPayment, itemKey, orderForDraft, transition, updateOrder } from "@/lib/orders";

// Task 07: delivery, "send my link again", late orders, refunds and disputes. Stripe's refund API is a fake that
// counts calls; webhook events are signed with the real library; Resend is a fake that records every send.

const refunds = vi.hoisted(() => ({ create: vi.fn() }));
const pis = vi.hoisted(() => ({ metadata: {} as Record<string, Record<string, string>> }));
vi.mock("@/lib/stripe", async () => {
  const { default: Real } = await import("stripe");
  const real = new Real("sk_test_x");
  const paymentIntents = { retrieve: async (pi: string) => ({ id: pi, metadata: pis.metadata[pi] ?? {} }) };
  return { stripe: () => ({ webhooks: real.webhooks, refunds, paymentIntents, checkout: { sessions: {} } }) };
});
const sent = vi.hoisted(() => [] as { to: string; subject: string; text: string; key: string }[]);
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async (m: { to: string; subject: string; text: string }, o: { idempotencyKey: string }) => {
        sent.push({ ...m, key: o.idempotencyKey });
        return { data: { id: "em_1" }, error: null };
      },
    };
  },
}));

import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { POST as linkAgain } from "@/app/api/orders/link/route";
import { deliverMovie, flagIfLate, resendLink } from "@/lib/delivery";
import { flushOutbox } from "@/lib/fulfil";
import { movieForToken } from "@/lib/privacy";
import { approve, redo, startProduction } from "@/lib/production";
import { refundOrder } from "@/lib/refunds";
import { dayReport } from "@/lib/analytics";
import { getStory } from "@/lib/stories";

const SECRET = "whsec_test_secret";
const signer = new Stripe("sk_test_x");
const story = getStory("ocean-quest")!;
const content: OrderContent = {
  story: "ocean-quest",
  offer: "single",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: story.scenes.map((_, i) => `https://v3.fal.media/files/s${i}.jpg`),
};

let id = "";
let n = 0;
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("EMAIL_FROM", "movies@site.test");
  vi.stubEnv("ORDERS_EMAIL", "studio@site.test");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://site.test");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  sent.length = 0;
  pis.metadata = {};
  refunds.create.mockReset();
  refunds.create.mockImplementation(async (p: { payment_intent: string }, o: { idempotencyKey: string }) => ({
    id: `re_${o.idempotencyKey.split(":").pop()}`,
    amount: 3900,
    currency: "usd",
    status: "succeeded",
    payment_intent: p.payment_intent,
  }));
  id = (await orderForDraft("0123456789abcdef0123", content, "v1")).id;
  await transition(id, ["checkout"], "paid", "test", (o) => ({
    stripe: { ...o.stripe, paymentIntent: "pi_1", paidSession: "cs_1" },
    paidAt: new Date().toISOString(),
    dueAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
  }));
  await indexPayment("pi_1", id);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Production done and the master approved (version v). */
async function approved() {
  expect((await startProduction(id)).ok).toBe(true);
  await updateOrder(id, (o) => ({
    ...o,
    status: "review",
    production: { ...o.production!, master: { ...o.production!.master, status: "done", ref: `https://v3.fal.media/files/m${o.production!.master.version}.mp4` } },
  }));
  expect(await approve(id)).toBe(true);
}
const keys = async () => (await getOrder(id))!.outbox.map(itemKey);

function signed(type: string, object: Record<string, unknown>) {
  const payload = JSON.stringify({ id: `evt_${++n}`, object: "event", type, livemode: false, created: 1, data: { object } });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return webhook(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body: payload }));
}

describe("delivering the movie (task 07)", () => {
  it("delivers once: the private link by email, nothing that names the child in the subject", async () => {
    await approved();
    const r = await deliverMovie(id);
    expect(r.ok).toBe(true);
    const o = (await getOrder(id))!;
    expect(o.status).toBe("delivered");
    expect(o.deliveredAt).toBeTruthy();
    expect(await deliverMovie(id)).toMatchObject({ ok: true }); // a second click sends nothing new
    expect((await keys()).filter((k) => k.startsWith("customer-delivered"))).toEqual(["customer-delivered:v1"]);
    await flushOutbox(id);
    const mail = sent.find((m) => m.subject.startsWith("Your movie is ready"))!;
    expect(mail.to).toBe("parent@site.test");
    expect(mail.text).toContain(`https://site.test/watch?t=${o.delivery!.token}`);
    expect(mail.text).toContain("within 14 days of delivery");
    expect(mail.subject).not.toContain("Zorbalina");
    expect(mail.key).toBe(`${id}:customer-delivered:v1`);
  });

  it("can't deliver before the team approved the movie", async () => {
    expect(await deliverMovie(id)).toMatchObject({ ok: false });
    expect((await getOrder(id))!.status).toBe("paid");
  });

  it("a fix after delivery is sent as an updated movie, and the family keeps the old one meanwhile", async () => {
    await approved();
    await deliverMovie(id);
    expect(await redo(id, story.scenes[0].key, "clip", "hands looked odd")).toBe(true);
    const during = (await getOrder(id))!;
    expect(during.status).toBe("rendering");
    expect((await movieForToken(during.delivery!.token))?.ref).toContain("m1.mp4"); // still the approved v1
    expect(await flagIfLate(id, Date.now() + 72 * 3600_000)).toBe(false); // a fix isn't "late"
    await updateOrder(id, (o) => ({ ...o, status: "review", production: { ...o.production!, master: { ...o.production!.master, status: "done", ref: "https://v3.fal.media/files/m2.mp4" } } }));
    expect(await approve(id)).toBe(true);
    expect((await deliverMovie(id)).ok).toBe(true);
    await flushOutbox(id);
    expect(sent.map((m) => m.subject.split(" · ")[0])).toEqual(["Your movie is ready", "Your updated movie is ready"]);
    expect(await keys()).toContain("customer-delivered:v2");
  });

  it("sends the link again only to the order's email, at most 3 times a day", async () => {
    expect(await resendLink(id)).toBe("not_delivered");
    await approved();
    await deliverMovie(id);
    const ask = () => linkAgain(new Request("https://site.test/api/orders/link", { method: "POST", headers: { origin: "https://site.test", host: "site.test" }, body: JSON.stringify({ order: id }) }));
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
    expect(await resendLink(id, Date.now() + 25 * 3600_000)).toBe("queued"); // a day later it works again
    await flushOutbox(id);
    const again = sent.filter((m) => m.subject.startsWith("Your movie link"));
    expect(again.length).toBe(4);
    expect(new Set(again.map((m) => m.to))).toEqual(new Set(["parent@site.test"]));
  });

  it("a late order gets one apology with a refund offer, and the team one alert", async () => {
    const later = Date.now() + 49 * 3600_000;
    expect(await flagIfLate(id)).toBe(false);
    expect(await flagIfLate(id, later)).toBe(true);
    expect(await flagIfLate(id, later + 3600_000)).toBe(false);
    expect(await keys()).toEqual(expect.arrayContaining(["customer-delay", "studio-late"]));
    await flushOutbox(id);
    const apology = sent.find((m) => m.subject.startsWith("A short delay"))!;
    expect(apology.text).toContain("refund you in full (US$39)");
    expect(sent.find((m) => m.to === "studio@site.test" && m.subject.startsWith("LATE"))).toBeTruthy();
  });
});

describe("refunds (task 07, Q07)", () => {
  it("two clicks at once make one refund; the order is refunded, the family emailed, the link dead", async () => {
    await approved();
    const { token } = (await deliverMovie(id)) as { ok: true; token: string };
    const [a, b] = await Promise.all([refundOrder(id, "family asked"), refundOrder(id, "family asked")]);
    expect(refunds.create).toHaveBeenCalledTimes(1);
    expect([a, b].filter((r) => r.ok && !("already" in r && r.already))).toHaveLength(1);
    expect(refunds.create.mock.calls[0][1]).toEqual({ idempotencyKey: `refund:${id}:1` });
    const o = (await getOrder(id))!;
    expect(o.status).toBe("refunded");
    expect(o.refunds).toEqual([expect.objectContaining({ id: "re_1", amountCents: 3900, status: "succeeded" })]);
    expect(await movieForToken(token)).toBeNull();
    expect(await refundOrder(id)).toMatchObject({ ok: true, already: true }); // a third click: nothing
    expect(refunds.create).toHaveBeenCalledTimes(1);
    await flushOutbox(id);
    expect(sent.filter((m) => m.subject.startsWith("Refund issued"))).toHaveLength(1);
  });

  it("a lost answer from Stripe is retried with the same key, so it can't refund twice", async () => {
    refunds.create.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), {}));
    const now = Date.now();
    expect(await refundOrder(id, "", now)).toMatchObject({ ok: false });
    expect((await getOrder(id))!.refundRequest).toMatchObject({ status: "requested", attempt: 1 });
    expect(await refundOrder(id, "", now + 5_000)).toMatchObject({ ok: true, already: true }); // too soon: in progress
    expect(await refundOrder(id, "", now + 61_000)).toMatchObject({ ok: true, status: "succeeded" });
    expect(refunds.create.mock.calls.map((c) => c[1].idempotencyKey)).toEqual([`refund:${id}:1`, `refund:${id}:1`]);
  });

  it("a refund Stripe refuses for good lets the next click try again with a new key", async () => {
    refunds.create.mockRejectedValueOnce(Object.assign(new Error("charge disputed"), { statusCode: 400 }));
    expect(await refundOrder(id)).toMatchObject({ ok: false });
    expect((await getOrder(id))!.refundRequest).toMatchObject({ status: "failed" });
    expect(await refundOrder(id)).toMatchObject({ ok: true });
    expect(refunds.create.mock.calls.map((c) => c[1].idempotencyKey)).toEqual([`refund:${id}:1`, `refund:${id}:2`]);
  });

  it("a refund that fails while its click waits for Stripe's answer can be tried again (Codex review, stage 4)", async () => {
    refunds.create.mockImplementationOnce(async (p: { payment_intent: string }) => {
      // refund.failed reaches the webhook before the API answers.
      const failed = { object: "refund", id: "re_slow", amount: 3900, currency: "usd", status: "failed", payment_intent: p.payment_intent, metadata: { order_id: id } };
      expect((await signed("refund.failed", failed)).status).toBe(200);
      return { id: "re_slow", amount: 3900, currency: "usd", status: "pending", payment_intent: p.payment_intent };
    });
    await refundOrder(id);
    const o = (await getOrder(id))!;
    expect(o.refundRequest).toMatchObject({ status: "failed", refundId: "re_slow" });
    expect(o.refunds).toEqual([expect.objectContaining({ id: "re_slow", status: "failed" })]); // the late "pending" answer didn't undo it
    expect(await refundOrder(id)).toMatchObject({ ok: true, status: "succeeded" }); // the team can try again
    expect(refunds.create.mock.calls.map((c) => c[1].idempotencyKey)).toEqual([`refund:${id}:1`, `refund:${id}:2`]);
  });

  it("records refunds from Stripe's events once, including one made in the Stripe dashboard", async () => {
    const refund = { object: "refund", id: "re_dash", amount: 1000, currency: "usd", status: "succeeded", payment_intent: "pi_1", metadata: {} };
    expect((await signed("refund.created", refund)).status).toBe(200);
    expect((await signed("refund.updated", refund)).status).toBe(200); // same state again: nothing new
    let o = (await getOrder(id))!;
    expect(o.refunds).toEqual([expect.objectContaining({ id: "re_dash", amountCents: 1000, status: "succeeded" })]);
    expect(o.status).toBe("paid"); // a partial refund: the movie is still owed
    expect((await keys()).filter((k) => k.startsWith("customer-refunded"))).toEqual(["customer-refunded:re_dash"]);
    await signed("refund.created", { ...refund, id: "re_rest", amount: 2900 });
    o = (await getOrder(id))!;
    expect(o.status).toBe("refunded"); // the rest came back too
  });

  it("a failed refund and a dispute alert the team", async () => {
    await signed("refund.failed", { object: "refund", id: "re_x", amount: 3900, currency: "usd", status: "failed", payment_intent: "pi_1", metadata: { order_id: id } });
    await signed("charge.dispute.created", { object: "dispute", id: "dp_1", amount: 3900, currency: "usd", status: "needs_response", reason: "fraudulent", payment_intent: "pi_1", metadata: {} });
    const o = (await getOrder(id))!;
    expect(o.status).toBe("paid");
    expect(o.disputes).toEqual([expect.objectContaining({ id: "dp_1", status: "needs_response", reason: "fraudulent" })]);
    expect(await keys()).toEqual(expect.arrayContaining(["studio-refund-failed:re_x", "studio-dispute:dp_1"]));
    await flushOutbox(id);
    expect(sent.filter((m) => m.to === "studio@site.test").map((m) => m.subject.split(" on ")[0])).toEqual(
      expect.arrayContaining(["ACTION: refund failed", "ACTION: dispute"]),
    );
  });

  it("a late \"pending\" event can't undo a refund that already succeeded (Codex review, stage 4)", async () => {
    const a = { object: "refund", id: "re_a", amount: 1000, currency: "usd", status: "succeeded", payment_intent: "pi_1", metadata: {} };
    await signed("refund.updated", a);
    await signed("refund.created", { ...a, status: "pending" }); // delivered after the success
    let o = (await getOrder(id))!;
    expect(o.refunds).toEqual([expect.objectContaining({ id: "re_a", status: "succeeded" })]);
    await signed("refund.created", { ...a, id: "re_b", amount: 2900 });
    o = (await getOrder(id))!;
    expect(o.status).toBe("refunded"); // $10 + $29: all of it is back
    // A refund that fails after it succeeded (rare, but Stripe does it) is recorded and alerts the team.
    await signed("refund.failed", { ...a, status: "failed" });
    o = (await getOrder(id))!;
    expect(o.refunds!.find((x) => x.id === "re_a")!.status).toBe("failed");
    expect(await keys()).toContain("studio-refund-failed:re_a");
  });

  it("a refund or dispute that arrives before its payment's event waits for it instead of being dropped (Codex review, stage 4)", async () => {
    const { id: late } = await orderForDraft("fedcba9876543210fedc", content, "v1"); // checkout event still on its way
    pis.metadata = { pi_late: { order_id: late } }; // set on the PaymentIntent at checkout
    const dash = { object: "refund", id: "re_early", amount: 3900, currency: "usd", status: "succeeded", payment_intent: "pi_late", metadata: {} };
    const early = JSON.stringify({ id: "evt_early", object: "event", type: "refund.created", livemode: false, created: 1, data: { object: dash } });
    const send = (payload: string) =>
      webhook(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": signer.webhooks.generateTestHeaderString({ payload, secret: SECRET }) }, body: payload }));
    expect((await send(early)).status).toBe(500); // Stripe will send it again
    const dp = { object: "dispute", id: "dp_early", amount: 3900, currency: "usd", status: "needs_response", reason: "fraudulent", payment_intent: "pi_late", metadata: {} };
    expect((await signed("charge.dispute.created", dp)).status).toBe(500);
    const before = (await getOrder(late))!;
    expect([before.status, before.refunds ?? [], before.disputes ?? []]).toEqual(["checkout", [], []]);
    const paid = { object: "checkout.session", id: "cs_late", mode: "payment", amount_total: 3900, currency: "usd", payment_status: "paid", payment_intent: "pi_late", livemode: false, metadata: { order_id: late }, client_reference_id: late };
    expect((await signed("checkout.session.completed", paid)).status).toBe(200);
    expect((await send(early)).status).toBe(200); // the retry
    expect((await signed("charge.dispute.created", dp)).status).toBe(200);
    const o = (await getOrder(late))!;
    expect(o.status).toBe("refunded"); // not "paid" with a refunded payment
    expect(o.disputes).toEqual([expect.objectContaining({ id: "dp_early" })]);
  });

  it("a refund that fails after a full refund succeeded makes the order refundable again (Codex review, stage 4)", async () => {
    const a = { object: "refund", id: "re_a", amount: 1000, currency: "usd", status: "succeeded", payment_intent: "pi_1", metadata: {} };
    await signed("refund.created", a);
    await signed("refund.created", { ...a, id: "re_b", amount: 2900 });
    expect((await getOrder(id))!.status).toBe("refunded");
    const today = new Date().toISOString().slice(0, 10);
    expect((await dayReport(today, "test")).money.usd).toMatchObject({ refundedCents: 3900, refunds: 2 });
    await signed("refund.failed", { ...a, status: "failed" }); // $10 didn't reach the family after all
    await signed("refund.failed", { ...a, status: "failed" }); // and Stripe tells us twice
    const o = (await getOrder(id))!;
    expect(o.status).toBe("paid"); // owed $10 again: the desk can refund it
    expect(o.history.at(-1)?.note).toContain("owed US$10 again");
    expect((await dayReport(today, "test")).money.usd).toMatchObject({ refundedCents: 2900, refunds: 1 }); // as Stripe sees it
    expect(await refundOrder(id)).toMatchObject({ ok: true });
    expect(refunds.create).toHaveBeenCalledTimes(1);
    expect((await getOrder(id))!.status).toBe("refunded");
  });

  it("ignores refunds of payments that aren't ours", async () => {
    const r = await signed("refund.created", { object: "refund", id: "re_other", amount: 100, currency: "usd", status: "succeeded", payment_intent: "pi_other", metadata: {} });
    expect(await r.json()).toMatchObject({ ignored: "refund of an unknown payment" });
  });
});
