import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, orderForDraft } from "@/lib/orders";

// Task 11: the "3 frames vs 7" preview test. Stable groups per anonymous session; per group: visitors, previews,
// checkouts, orders, money, refunds, preview and production spend, and the contribution per 100 visitors.
// Webhook events are signed with the real library; fal and Stripe's API are fakes.

const fal = vi.hoisted(() => {
  const calls: { model: string; input: Record<string, unknown>; tags: Record<string, string> }[] = [];
  let n = 0;
  const submit = async (model: string, o: { input: Record<string, unknown>; tags: Record<string, string> }) => {
    calls.push({ model, input: o.input, tags: o.tags });
    return { request_id: `req-${++n}` };
  };
  return { calls, submit };
});
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), falClient: () => ({ queue: { submit: fal.submit } }) }));
vi.mock("@/lib/stripe", async () => {
  const { default: Real } = await import("stripe");
  const real = new Real("sk_test_x");
  return {
    stripe: () => ({
      webhooks: real.webhooks,
      paymentIntents: { retrieve: async (pi: string) => ({ id: pi, metadata: {}, latest_charge: null }) },
      refunds: { create: vi.fn() },
      checkout: { sessions: {} },
    }),
  };
});

import { POST as events } from "@/app/api/events/route";
import { POST as scenes } from "@/app/api/preview/scenes/route";
import { GET as report } from "@/app/api/studio/report/route";
import { FEE_FIXED_CENTS, FEE_PERCENT, funnelId, testReport, trackSpend, trackStage, trackVisit } from "@/lib/analytics";
import { spentToday } from "@/lib/budget";
import { FRAMES_TEST, SHORT_SCENES, anonKeeper, forcedVariant, framesTestOn, previewSceneCount, variantFor } from "@/lib/experiment";
import { getStory } from "@/lib/stories";

const SECRET = "whsec_test_secret";
const signer = new Stripe("sk_test_x");
const DRAFT = "0123456789abcdef0123";
const OTHER = "fedcba9876543210fedc";
const T = Date.parse("2026-12-13T12:00:00Z");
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
  sceneRefs: ["https://v3.fal.media/files/s1.jpg", "https://v3.fal.media/files/s2.jpg", "", "", ""],
};

/** Random-looking session ids (UUID v4 shape) from a seed, so the test is the same every run. */
function anon(seed: number): string {
  let x = seed * 2654435761;
  const hex = Array.from({ length: 32 }, () => {
    x = (Math.imul(x ^ (x >>> 15), 2246822507) + 0x9e3779b9) >>> 0;
    return (x % 16).toString(16);
  }).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

let store: MemoryKv;
let n = 0;
let ip = 0;
beforeEach(() => {
  store = new MemoryKv();
  setKvForTests(store);
  fal.calls.length = 0;
  vi.stubEnv("NEXT_PUBLIC_FRAMES_TEST", "on");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("STUDIO_KEY", "studio-key");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.9.0.${++ip}`, ...headers },
    body: JSON.stringify(body),
  });

function signed(type: string, object: Record<string, unknown>) {
  const payload = JSON.stringify({ id: `evt_${++n}`, object: "event", type, livemode: false, created: Math.floor(T / 1000), data: { object } });
  const header = signer.webhooks.generateTestHeaderString({ payload, secret: SECRET });
  return import("@/app/api/stripe/webhook/route").then(({ POST }) =>
    POST(new Request("https://site.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": header }, body: payload })),
  );
}
const session = (order: string, over: Record<string, unknown> = {}) => ({
  object: "checkout.session",
  id: "cs_test_1",
  mode: "payment",
  amount_total: 3900,
  currency: "usd",
  payment_status: "paid",
  payment_intent: "pi_1",
  livemode: false,
  metadata: { order_id: order },
  client_reference_id: order,
  ...over,
});
const refund = (order: string, over: Record<string, unknown> = {}) => ({
  object: "refund",
  id: "re_1",
  amount: 3900,
  currency: "usd",
  status: "succeeded",
  payment_intent: "pi_1",
  created: Math.floor(T / 1000) + 60,
  metadata: { order_id: order },
  ...over,
});

describe("groups (task 11)", () => {
  it("a session keeps its group, and groups split about half and half", () => {
    const ids = Array.from({ length: 4000 }, (_, i) => anon(i + 1));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids.slice(0, 50)) {
      expect(variantFor(id)).toBe(variantFor(id));
      expect(variantFor(id.toUpperCase())).toBe(variantFor(id));
    }
    const short = ids.filter((id) => variantFor(id) === "f3").length / ids.length;
    expect(short).toBeGreaterThan(0.46);
    expect(short).toBeLessThan(0.54);
  });

  it("one session id per page, also without storage, so a visit and its preview share a group (Codex review)", () => {
    let n = 0;
    const make = () => anon(9000 + ++n);
    const blocked = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
    const page = anonKeeper(() => blocked, make);
    expect(page()).toBe(page());
    const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
    const page2 = anonKeeper(() => full, make);
    expect(page2()).toBe(page2());
    const kept = new Map<string, string>();
    const local = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const first = anonKeeper(() => local, make)();
    expect(anonKeeper(() => local, make)()).toBe(first); // the next page of the same browser
    kept.set("tmm:anon", "<not an id>");
    expect(anonKeeper(() => local, make)()).not.toBe("<not an id>");
  });

  it("the short preview paints two scenes, the full one every scene; the team can look at either", () => {
    expect(SHORT_SCENES).toBe(2);
    expect(previewSceneCount("f3", 6)).toBe(2);
    expect(previewSceneCount("f7", 6)).toBe(6);
    expect(previewSceneCount(undefined, 5)).toBe(5); // outside the test: as before
    expect(forcedVariant("?frames=3")).toBe("f3");
    expect(forcedVariant("?studio=1&frames=7")).toBe("f7");
    expect(forcedVariant("?frames=5")).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_FRAMES_TEST", "");
    expect(framesTestOn()).toBe(false); // off unless switched on
  });

  it("the short preview asks fal for the story's first two scenes only, as one preview (not a repaint)", async () => {
    const story = getStory("ocean-quest")!;
    const only = story.scenes.slice(0, 2).map((s) => s.key);
    const r = await scenes(
      post("/api/preview/scenes", { story: story.slug, avatarRef: "https://v3.fal.media/files/a.jpg", photoRefs: ["https://v3.fal.media/files/p.jpg"], only }, { "x-draft": DRAFT, "x-variant": "f3" }),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).jobs.map((j: { key: string }) => j.key)).toEqual(only);
    expect(fal.calls).toHaveLength(2);
    expect(fal.calls.every((c) => c.tags.kind === "scene")).toBe(true);
    expect(await spentToday("free")).toBe(8);
    const t = await testReport("test");
    expect(t.groups.f3).toMatchObject({ previews: 1, previewCents: 8 });
    expect(t.groups.f7).toMatchObject({ previews: 0, previewCents: 0 });
  });
});

describe("counting (task 11)", () => {
  it("a funnel joins its group with its first spend, for good; later spend and give-backs count there", async () => {
    await trackSpend("avatar", 4, { draftId: DRAFT, variant: "f3", pot: "free" });
    await trackSpend("scenes", 8, { draftId: DRAFT, variant: "f7", pot: "free" }); // a changed header doesn't move it
    await trackSpend("scenes", -4, { draftId: DRAFT, pot: "free" }); // given back, no header
    await trackSpend("avatar", 4, { draftId: OTHER, pot: "free" }); // not in the test: counted nowhere
    const t = await testReport("test");
    expect(t.groups.f3).toMatchObject({ previews: 1, previewCents: 8 });
    expect(t.groups.f7).toMatchObject({ previews: 0, previewCents: 0 });
  });

  it("nothing joins the test while it is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_FRAMES_TEST", "");
    await trackSpend("avatar", 4, { draftId: DRAFT, variant: "f3", pot: "free" });
    await trackVisit(anon(1));
    const t = await testReport("test");
    expect(t.on).toBe(false);
    expect(t.groups.f3).toMatchObject({ visitors: 0, previews: 0, previewCents: 0 });
  });

  it("visitors: each session once, in its own group; only real session ids", async () => {
    const a = anon(7);
    const b = [...Array(50).keys()].map((i) => anon(100 + i)).find((x) => variantFor(x) !== variantFor(a))!;
    for (const id of [a, a, a.toUpperCase(), b]) expect((await events(post("/api/events", { event: "visit", anon: id }))).status).toBe(204);
    expect((await events(post("/api/events", { event: "visit" }))).status).toBe(400);
    await trackVisit("not-a-session");
    const t = await testReport("test");
    expect(t.groups[variantFor(a)].visitors).toBe(1);
    expect(t.groups[variantFor(b)].visitors).toBe(1);
    const text = JSON.stringify([...(store as unknown as { data: Map<string, unknown> }).data.keys()]);
    expect(text).not.toContain(a); // only a keyed hash of the session id is stored
    expect(text).toContain(FRAMES_TEST);
  });

  it("checkout, payments, a duplicate payment, refunds and a failed refund count toward the funnel's group", async () => {
    const id = (await orderForDraft(DRAFT, content, "v1")).id;
    await trackSpend("scenes", 12, { draftId: DRAFT, variant: "f3", pot: "free" });
    await trackStage("checkout", DRAFT, "test");
    await trackStage("checkout", DRAFT, "test"); // once per funnel
    await signed("checkout.session.completed", session(id));
    await signed("checkout.session.completed", session(id)); // Stripe retries: counted once
    await signed("checkout.session.completed", session(id, { id: "cs_test_2", payment_intent: "pi_2" })); // paid twice
    await signed("refund.created", refund(id, { id: "re_dup", payment_intent: "pi_2", metadata: {} }));
    let g = (await testReport("test")).groups.f3;
    expect(g).toMatchObject({ checkouts: 1, orders: 1, payments: 2, paidCents: 7800, refunds: 1, refundedCents: 3900 });
    // The refund fails later: it leaves the group's totals, once.
    await signed("refund.updated", refund(id, { id: "re_dup", payment_intent: "pi_2", status: "failed", metadata: {} }));
    await signed("refund.updated", refund(id, { id: "re_dup", payment_intent: "pi_2", status: "failed", metadata: {} }));
    g = (await testReport("test")).groups.f3;
    expect(g).toMatchObject({ refunds: 0, refundedCents: 0 });
    expect((await testReport("test")).groups.f7).toMatchObject({ checkouts: 0, orders: 0, paidCents: 0 });
    expect((await testReport("live")).groups.f3.paidCents).toBe(0); // test money never shows as live
  });

  it("contribution per 100 visitors: paid − refunded − estimated fees − preview and production spend", async () => {
    const id = (await orderForDraft(DRAFT, content, "v1")).id;
    const visitors = [...Array(400).keys()].map((i) => anon(1000 + i)).filter((x) => variantFor(x) === "f3").slice(0, 100);
    for (const v of visitors) await trackVisit(v);
    await trackSpend("scenes", 12, { draftId: DRAFT, variant: "f3", pot: "free" });
    await signed("checkout.session.completed", session(id));
    await trackSpend("production", 250, { orderOf: DRAFT });
    const g = (await testReport("test")).groups.f3;
    const fees = Math.round((3900 * FEE_PERCENT) / 100) + FEE_FIXED_CENTS;
    expect(g.feeCents).toBe(fees);
    expect(g.contributionCents).toBe(3900 - fees - 12 - 250);
    expect(g.visitors).toBe(100);
    expect(g.per100Cents).toBe(g.contributionCents); // 100 visitors
    expect((await testReport("test")).groups.f7.per100Cents).toBeNull(); // no visitors yet
  });

  it("the team's tools never join the test", async () => {
    const { admit } = await import("@/lib/guard");
    const { studioToken } = await import("@/lib/studio");
    const req = post("/api/studio/voice", {}, { "x-draft": DRAFT, "x-variant": "f3", cookie: `tmm_studio=${studioToken("studio-key")}` });
    const ticket = await admit(req, "voice", "studio", 6);
    expect(ticket.refused).toBeNull();
    expect((await testReport("test")).groups.f3.previews).toBe(0);
  });

  it("the order desk's report shows the test, and stores nothing about the family", async () => {
    await trackSpend("avatar", 4, { draftId: DRAFT, variant: "f7", pot: "free" });
    const { studioToken } = await import("@/lib/studio");
    const r = await report(new Request("https://site.test/api/studio/report?day=2026-12-13", { headers: { cookie: `tmm_studio=${studioToken("studio-key")}` } }));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.experiment).toMatchObject({ test: FRAMES_TEST, on: true, mode: "test", groups: { f7: { previews: 1, previewCents: 4 } } });
    const entries = JSON.stringify([...(store as unknown as { data: Map<string, unknown> }).data.entries()]);
    for (const secret of ["Zorbalina", "parent@site.test", DRAFT]) expect(entries).not.toContain(secret);
    expect(entries).toContain(funnelId(DRAFT));
  });
});
