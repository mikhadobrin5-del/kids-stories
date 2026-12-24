import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { getStory } from "@/lib/stories";

// Tasks 14–15: pack and gift codes. Stripe's API is faked; emails and file copies are not sent.
vi.hoisted(() => vi.stubEnv("NEXT_PUBLIC_SUPPORT_EMAIL", "help@thatsme.test")); // read once, when offers.ts loads
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));
const { flushOutbox } = vi.hoisted(() => ({ flushOutbox: vi.fn(async () => 0) }));
vi.mock("@/lib/fulfil", () => ({ flushOutbox }));
vi.mock("@/lib/stripe", async () => {
  const { default: Real } = await import("stripe");
  const real = new Real("sk_test_x");
  return {
    stripe: () => ({
      webhooks: real.webhooks,
      paymentIntents: { retrieve: async (pi: string) => ({ id: pi, metadata: {}, latest_charge: null }) },
      checkout: { sessions: { create: async () => ({ id: "cs_test_g", url: "https://checkout.stripe.test/g", status: "open", expires_at: 9e9 }) } },
    }),
    siteUrl: () => "https://site.test",
  };
});

import * as credits from "@/lib/credits";
import { getOrder, listOrderIds, orderForDraft, updateOrder } from "@/lib/orders";

const SECRET = "whsec_test_secret";
const signer = new Stripe("sk_test_x");
const ENV = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: SECRET,
  KV_REST_API_URL: "https://kv.test",
  KV_REST_API_TOKEN: "t",
  NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test",
};
let n = 0;
let ip = 0;

async function signed(type: string, object: Record<string, unknown>) {
  const { POST } = await import("@/app/api/stripe/webhook/route");
  const payload = JSON.stringify({ id: `evt_${++n}`, object: "event", type, livemode: false, created: 1, data: { object } });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return POST(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body: payload }));
}
const paid = (orderId: string, amount: number) =>
  signed("checkout.session.completed", {
    object: "checkout.session",
    id: `cs_test_${orderId.slice(0, 6)}`,
    mode: "payment",
    amount_total: amount,
    currency: "usd",
    payment_status: "paid",
    payment_intent: `pi_${orderId.slice(0, 6)}`,
    livemode: false,
    metadata: { order_id: orderId },
    client_reference_id: orderId,
  });
const post = (path: string, body: unknown) =>
  new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.9.0.${++ip}` },
    body: JSON.stringify(body),
  });

const base = {
  story: "dino-valley",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon" as const,
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg"],
};

let store: MemoryKv;
beforeEach(() => {
  store = new MemoryKv();
  setKvForTests(store);
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  flushOutbox.mockClear();
});

const credit = (over: Partial<credits.Credit> = {}): credits.Credit => ({
  v: 1,
  kind: "pack",
  movies: 3,
  used: [{ order: "o0", at: "2026-12-01T00:00:00.000Z" }],
  email: "parent@site.test",
  source: "o0",
  paidAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2027-12-01T00:00:00.000Z",
  remindedAt: null,
  revokedAt: null,
  livemode: false,
  ...over,
});

describe("codes (tasks 14–15)", () => {
  it("are readable however they are typed, and nothing else passes", () => {
    const c = credits.newCode("gift");
    expect(c).toMatch(credits.CODE);
    expect(credits.cleanCode(c.toLowerCase().replace(/-/g, " "))).toBe(c);
    expect(credits.cleanCode("GIFT-0000-0000-0000")).toBeNull(); // 0, O, 1 and I are never in a code
    expect(credits.cleanCode("PK-ABCD")).toBeNull();
    expect(credits.cleanCode(42)).toBeNull();
  });

  it("pay one movie per order, once per order, until used up; expired and revoked codes refuse", async () => {
    const code = credits.newCode("pack");
    await credits.issueCredit(code, credit());
    expect(await credits.spendCredit(code, "o1")).toBe("ok");
    expect(await credits.spendCredit(code, "o1")).toBe("ok"); // the same order again: no second movie taken
    expect(credits.remaining((await credits.creditFor(code))!)).toBe(1);
    expect(await credits.spendCredit(code, "o2")).toBe("ok");
    expect(await credits.spendCredit(code, "o3")).toBe("used_up");
    await credits.giveBackCredit(code, "o2"); // that order couldn't be placed
    expect(await credits.spendCredit(code, "o3")).toBe("ok");
    expect(await credits.spendCredit("PK-AAAA-BBBB-CCCC", "o4")).toBe("unknown");

    const old = credits.newCode("gift");
    await credits.issueCredit(old, credit({ kind: "gift", movies: 1, used: [], expiresAt: "2026-01-01T00:00:00.000Z" }));
    expect(await credits.spendCredit(old, "o5")).toBe("expired");
    const gone = credits.newCode("gift");
    await credits.issueCredit(gone, credit({ kind: "gift", movies: 1, used: [] }));
    await credits.revokeCredit(gone);
    expect(await credits.spendCredit(gone, "o6")).toBe("revoked");
  });

  it("a replaced code stops working and the new one carries what is left", async () => {
    const a = credits.newCode("gift");
    const b = credits.newCode("gift");
    await credits.issueCredit(a, credit({ kind: "gift", movies: 1, used: [] }));
    await credits.replaceCode(a, b);
    expect(await credits.spendCredit(a, "o1")).toBe("revoked");
    expect(await credits.spendCredit(b, "o1")).toBe("ok");
  });

  it("reminds once, a month before the end, only for codes with movies left and an email", async () => {
    const now = Date.parse("2027-11-10T00:00:00.000Z");
    const soon = credits.newCode("pack");
    const later = credits.newCode("pack");
    const spent = credits.newCode("pack");
    await credits.issueCredit(soon, credit({ source: "o-soon" }));
    await credits.issueCredit(later, credit({ expiresAt: "2028-06-01T00:00:00.000Z" }));
    await credits.issueCredit(spent, credit({ movies: 1 }));
    const due = await credits.creditsToRemind(now);
    expect(due.map((x) => x.source)).toEqual(["o-soon"]);
    expect((await credits.creditsToRemind(now)).length).toBe(1); // not queued yet (a failed run): still due
    await credits.markReminded(due[0].id);
    expect(await credits.creditsToRemind(now)).toEqual([]); // never twice
    const forgotten = credits.newCode("pack");
    await credits.issueCredit(forgotten, credit());
    await credits.forgetCreditEmail(forgotten); // the buyer's data was erased: no reminder can be sent
    expect(await credits.creditsToRemind(now)).toEqual([]);
  });
});

describe("a pack pays its first movie and gives a code for two more (task 14)", () => {
  it("issues the code when Stripe confirms; a refund revokes it", async () => {
    const order = await orderForDraft("0123456789abcdef0123", { ...base, offer: "pack3" }, "v1", new Date(), 7900);
    expect(order.amountCents).toBe(7900); // the price this family was shown (the price test)
    expect((await paid(order.id, 7900)).status).toBe(200);
    const o = (await getOrder(order.id))!;
    expect(o.status).toBe("paid");
    const code = o.credit!.code;
    expect(code).toMatch(/^PK-/);
    expect(credits.remaining((await credits.creditFor(code))!)).toBe(2);
    expect(o.outbox.map((x) => x.kind)).toEqual(["studio-new-order", "customer-paid"]);

    await signed("refund.created", { object: "refund", id: "re_1", amount: 7900, currency: "usd", status: "succeeded", payment_intent: `pi_${order.id.slice(0, 6)}`, metadata: { order_id: order.id } });
    expect((await getOrder(order.id))!.status).toBe("refunded");
    expect((await credits.creditFor(code))!.revokedAt).not.toBeNull();
  });

  it("a refund that lands before the code is stored still stops it", async () => {
    const order = await orderForDraft("0123456789abcdef0124", { ...base, offer: "pack3" }, "v1", new Date(), 7900);
    const refund = () =>
      signed("refund.created", { object: "refund", id: "re_2", amount: 7900, currency: "usd", status: "succeeded", payment_intent: `pi_${order.id.slice(0, 6)}`, metadata: { order_id: order.id } });
    const set = store.set.bind(store);
    let raced = false;
    vi.spyOn(store, "set").mockImplementation(async (key, ...rest) => {
      if (key.startsWith("credit:") && !raced) {
        raced = true;
        await refund(); // the order is paid, its code isn't stored yet
      }
      return set(key, ...rest);
    });
    expect((await paid(order.id, 7900)).status).toBe(200);
    expect(raced).toBe(true);
    const o = (await getOrder(order.id))!;
    expect(o.status).toBe("refunded");
    expect((await credits.creditFor(o.credit!.code))!.revokedAt).not.toBeNull();
  });
});

describe("a code pays for a preview's movie (tasks 14–15)", () => {
  const DEDICATION = "This movie is for Zorbalina, with love from Dad.";
  const REC = "https://v3.fal.media/files/dedication-1.mp3";
  const draftId = "abcdef0123456789abcd";
  const body = (code: string) => ({
    code,
    draftId,
    story: "dino-valley",
    offer: "single",
    childName: "Zorbalina",
    relationship: "Dad",
    age: 3,
    email: "other@site.test",
    consent: true,
    consentVersion: "2026-12-13",
    photoRefs: ["https://v3.fal.media/files/photo-zz.jpg"],
    look: "toon",
    avatarRef: "https://v3.fal.media/files/a.jpg",
    sceneRefs: getStory("dino-valley")!.scenes.map((_, i) => `https://v3.fal.media/files/s${i}.jpg`),
    nameCheck: { saying: "", dedication: DEDICATION, recordingRef: REC },
  });
  async function redeem() {
    const { rememberRecording } = await import("@/lib/name-recording");
    await rememberRecording(REC, { draft: draftId, name: "Zorbalina", saying: "", dedication: DEDICATION, voice: "George", lang: "en" }, Date.now());
    return (await import("@/app/api/credits/redeem/route")).POST;
  }

  it("orders the movie at once, with no card; a repeat answers the same; a used-up or sandbox-only code refuses", async () => {
    const POST = await redeem();
    const code = credits.newCode("gift");
    await credits.issueCredit(code, credit({ kind: "gift", movies: 1, used: [] }));
    const r = await POST(post("/api/credits/redeem", body(code.toLowerCase())));
    expect(r.status).toBe(200);
    const { orderId } = (await r.json()) as { orderId: string };
    const o = (await getOrder(orderId))!;
    expect(o).toMatchObject({ status: "paid", amountCents: 0, paidWith: credits.codeRef(code) });
    expect(o.dueAt).not.toBeNull();
    expect(o.outbox.map((x) => x.kind)).toEqual(["studio-new-order", "customer-paid"]);
    expect(JSON.stringify(o)).not.toContain(code); // the order keeps a reference, not the code itself
    expect((await listOrderIds("paid")).ids).toEqual([orderId]);
    await store.del("orders:paid"); // as if the first try failed right after "paid" (Codex review)
    expect((await POST(post("/api/credits/redeem", body(code)))).status).toBe(200); // the same request again...
    expect((await listOrderIds("paid")).ids).toEqual([orderId]); // ...finishes what the first one started

    const twice = credits.newCode("gift");
    await credits.issueCredit(twice, credit({ kind: "gift", movies: 1, used: [] }));
    await updateOrder(orderId, (x) => ({ ...x, status: "checkout", paidWith: null })); // pretend it is a new order
    // The same request arrives again while the first is between taking the movie and marking the order paid.
    const cas = store.cas.bind(store);
    let second: Promise<Response> | null = null;
    vi.spyOn(store, "cas").mockImplementation(async (key, prev, next, ...rest) => {
      if (!second && key === `order:${orderId}` && next && JSON.parse(next).status === "paid") {
        second = POST(post("/api/credits/redeem", body(twice)));
        await second;
      }
      return cas(key, prev, next, ...rest);
    });
    const first = await POST(post("/api/credits/redeem", body(twice)));
    expect(second).not.toBeNull();
    expect([first.status, (await second!).status]).toEqual([200, 200]);
    expect(credits.remaining((await credits.creditFor(twice))!)).toBe(0); // one movie, one use: nothing is given back
    vi.mocked(store.cas).mockRestore();

    const other = credits.newCode("gift");
    await credits.issueCredit(other, credit({ kind: "gift", movies: 1, used: [{ order: "x", at: "2026-12-02T00:00:00.000Z" }] }));
    await updateOrder(orderId, (x) => ({ ...x, status: "checkout", paidWith: null })); // pretend it is a new order
    expect((await POST(post("/api/credits/redeem", body(other)))).status).toBe(400);

    const live = credits.newCode("gift");
    await credits.issueCredit(live, credit({ kind: "gift", movies: 1, used: [], livemode: true }));
    const refused = await POST(post("/api/credits/redeem", body(live)));
    expect(refused.status).toBe(400);
    expect(credits.remaining((await credits.creditFor(live))!)).toBe(1);
  });
});

describe("a gift (task 15)", () => {
  it("is bought without a photo, gives a code and a card link, and needs no studio work; replacing the card kills the old link", async () => {
    const { POST: buy } = await import("@/app/api/gift/checkout/route");
    const r = await buy(post("/api/gift/checkout", { giftId: "0f8e2c1a-6b7d-4e3f-9a10-2b3c4d5e6f70", email: "gran@site.test", from: "Grandma", to: "Max", message: "Happy New Year!" }));
    expect(r.status).toBe(200);
    const { orderId } = (await r.json()) as { orderId: string };
    expect((await buy(post("/api/gift/checkout", { giftId: "1f8e2c1a-6b7d-4e3f-9a10-2b3c4d5e6f70", email: "g@site.test", from: "A", to: "B", message: "see www.spam.com" }))).status).toBe(400);

    await paid(orderId, 3900);
    const o = (await getOrder(orderId))!;
    expect(o.status).toBe("paid");
    expect(o.dueAt).toBeNull(); // nothing to make until the code is used
    expect(o.outbox.map((x) => x.kind)).toEqual(["customer-paid"]); // no studio order for a gift
    const { card, manage, code } = o.credit!;

    const { GET } = await import("@/app/api/gift/card/route");
    const seen = await (await GET(new Request(`https://site.test/api/gift/card?t=${card}`))).json();
    expect(seen).toMatchObject({ from: "Grandma", to: "Max", message: "Happy New Year!", code, left: 1 });
    expect(seen.card).toBeUndefined(); // the person receiving it can't replace it
    expect((await (await GET(new Request(`https://site.test/api/gift/card?k=${manage}`))).json()).card).toBe(card);

    const { POST: replace } = await import("@/app/api/gift/replace/route");
    expect((await replace(post("/api/gift/replace", { k: manage }))).status).toBe(200);
    expect((await GET(new Request(`https://site.test/api/gift/card?t=${card}`))).status).toBe(404);
    const now = (await getOrder(orderId))!.credit!;
    expect(now.code).not.toBe(code);
    expect(await credits.spendCredit(code, "o1")).toBe("revoked");
    expect((await GET(new Request(`https://site.test/api/gift/card?t=${now.card}`))).status).toBe(200);

    // The same tab buys a second gift: its old id belongs to a paid order, so the browser is told to start anew.
    const again = await buy(post("/api/gift/checkout", { giftId: "0f8e2c1a-6b7d-4e3f-9a10-2b3c4d5e6f70", email: "gran@site.test", from: "Grandma", to: "Mia", message: "" }));
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "new_gift" });
  });

  it("a replacement cut short by a storage failure is finished by a retry, with the same new code (Codex review)", async () => {
    const { POST: buy } = await import("@/app/api/gift/checkout/route");
    const { orderId } = (await (await buy(post("/api/gift/checkout", { giftId: "2f8e2c1a-6b7d-4e3f-9a10-2b3c4d5e6f70", email: "g@site.test", from: "A", to: "B", message: "" }))).json()) as { orderId: string };
    await paid(orderId, 3900);
    const { code: old, manage } = (await getOrder(orderId))!.credit!;
    const { POST: replace } = await import("@/app/api/gift/replace/route");
    const set = store.set.bind(store);
    let fail = true;
    vi.spyOn(store, "set").mockImplementation(async (k, v, o) => {
      if (fail && k.startsWith("credit:") && o?.onlyIfAbsent) throw new Error("store down"); // issuing the new code fails
      return set(k, v, o);
    });
    expect((await replace(post("/api/gift/replace", { k: manage }))).status).toBe(502);
    const next = (await getOrder(orderId))!.credit!.next!;
    expect(await credits.spendCredit(old, "x")).toBe("revoked"); // the old code already stopped...
    fail = false;
    expect((await replace(post("/api/gift/replace", { k: manage }))).status).toBe(200); // ...and the retry finishes
    const c = (await getOrder(orderId))!.credit!;
    expect(c).toMatchObject({ code: next.code, card: next.card, next: null });
    expect(credits.remaining((await credits.creditFor(next.code))!)).toBe(1);
  });
});

describe("the pack's price test (task 14)", () => {
  it("splits visitors in two stable groups, charges only a price on test, and counts money per group", async () => {
    const { priceGroupFor, PRICE_GROUPS } = await import("@/lib/experiment");
    const { packPriceFor } = await import("@/lib/offers");
    const anon = "5b0c7a7e-1111-4222-8333-944455556666";
    expect(priceGroupFor(anon)).toBe(priceGroupFor(anon.toUpperCase()));
    const groups = new Set(Array.from({ length: 40 }, (_, i) => priceGroupFor(`5b0c7a7e-1111-4222-8333-9444555566${String(i).padStart(2, "0")}`)));
    expect([...groups].sort()).toEqual([...PRICE_GROUPS].sort());
    expect(packPriceFor(7900, true)).toBe(7900);
    expect(packPriceFor(100, true)).toBeNull(); // a made-up price is never charged
    expect(packPriceFor(7900, false)).toBeNull(); // the test is off: the standard price

    const { trackPriceCheckout, trackPayment, trackRefund, priceReport } = await import("@/lib/analytics");
    const draft = "0123456789abcdef9999";
    await trackPriceCheckout(draft, "p7900", "test");
    await trackPriceCheckout(draft, "p6900", "test"); // joined once: the first price it saw
    await trackPayment({ session: "cs_1", draftId: draft, amountCents: 7900, currency: "usd", at: Date.now(), mode: "test" });
    await trackRefund({ id: "re_1", draftId: draft, amountCents: 1000, currency: "usd", at: Date.now(), mode: "test" });
    const r = await priceReport("test");
    expect(r.groups.p7900).toMatchObject({ checkouts: 1, payments: 1, paidCents: 7900, refunds: 1, refundedCents: 1000 });
    expect(r.groups.p6900).toMatchObject({ checkouts: 0, payments: 0, paidCents: 0 });
  });
});
