import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryKv } from "@/lib/kv";
import { getStory } from "@/lib/stories";

type CreateArgs = [Record<string, unknown>, { idempotencyKey: string }];
type FakeSession = { id: string; url: string | null; status: "open" | "complete" | "expired"; expires_at: number };

// A small fake of Stripe Checkout that keeps Stripe's idempotency rules: the same key with the same parameters
// returns the same session; the same key with other parameters is a 400.
const fake = vi.hoisted(() => ({
  sessions: new Map<string, FakeSession>(),
  byKey: new Map<string, { params: string; id: string }>(),
  next: null as null | "lost" | "invalid" | "busy", // the next create: loses its response, is refused, or meets a parallel request
  expireRace: false, // the old session completes just as we try to expire it
}));
const create = vi.fn(async (params: Record<string, unknown>, opts: { idempotencyKey: string }) => {
  const seen = fake.byKey.get(opts.idempotencyKey);
  if (seen && seen.params !== JSON.stringify(params)) throw Object.assign(new Error("idempotency_error"), { statusCode: 400 });
  if (fake.next === "busy") {
    fake.next = null;
    throw Object.assign(new Error("idempotency_key_in_use"), { statusCode: 409 });
  }
  if (!seen && fake.next === "invalid") {
    fake.next = null;
    throw Object.assign(new Error("invalid_request"), { statusCode: 400 });
  }
  let s = seen && fake.sessions.get(seen.id);
  if (!s) {
    const id = `cs_test_${fake.sessions.size + 1}`;
    s = { id, url: `https://checkout.stripe.test/${id}`, status: "open", expires_at: Math.floor(Date.now() / 1000) + 24 * 3600 };
    fake.sessions.set(id, s);
    fake.byKey.set(opts.idempotencyKey, { params: JSON.stringify(params), id });
  }
  if (fake.next === "lost") {
    fake.next = null;
    throw new Error("socket hang up"); // Stripe made the session, but we never heard back
  }
  return { ...s };
});
const retrieve = vi.fn(async (id: string) => ({ ...fake.sessions.get(id)! }));
const expire = vi.fn(async (id: string) => {
  const s = fake.sessions.get(id)!;
  if (fake.expireRace) s.status = "complete";
  if (s.status !== "open") throw Object.assign(new Error("session not open"), { statusCode: 400 });
  s.status = "expired";
  return { ...s };
});
vi.mock("@/lib/stripe", () => ({
  stripe: () => ({ checkout: { sessions: { create, retrieve, expire } } }),
  siteUrl: () => "https://site.test",
}));

// Task 12: the dedication the family heard (the server remembers what each recording says; see route()).
const DEDICATION = "This movie is for Zorbalina, with love from Dad.";
const SAYING = "ZOR-ba-lee-na";
const RECORDINGS: [string, string][] = [
  ["Zorbalina", "https://v3.fal.media/files/dedication-1.mp3"],
  ["Анна-Мария O'Brien", "https://v3.fal.media/files/dedication-2.mp3"],
];

const order = {
  draftId: "0123456789abcdef0123",
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  relationship: "Dad",
  age: 3,
  email: "parent@site.test",
  consent: true,
  consentVersion: "2026-12-13",
  photoRefs: ["https://v3.fal.media/files/photo-zz.jpg"],
  look: "toon",
  avatarRef: "https://v3.fal.media/files/a.jpg",
  // One per story scene, in order; the second one failed in the preview ("": production paints it).
  sceneRefs: getStory("dino-valley")!.scenes.map((_, i) => (i === 1 ? "" : `https://v3.fal.media/files/s${i}.jpg`)),
  nameCheck: { saying: SAYING, dedication: DEDICATION, recordingRef: RECORDINGS[0][1] },
};

const OPEN = {
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_x",
  KV_REST_API_URL: "https://kv.test",
  KV_REST_API_TOKEN: "t",
  NEXT_PUBLIC_SUPPORT_EMAIL: "help@thatsme.test",
};

let ip = 0;
const post = (body: unknown) =>
  new Request("https://site.test/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `10.1.0.${++ip}` },
    body: JSON.stringify(body),
  });

async function route(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  (await import("@/lib/kv")).setKvForTests(new MemoryKv());
  const { rememberRecording } = await import("@/lib/name-recording");
  for (const [name, ref] of RECORDINGS) {
    await rememberRecording(ref, { draft: order.draftId, name, saying: SAYING, dedication: DEDICATION, voice: "George", lang: "en" }, Date.UTC(2026, 11, 14, 7));
  }
  return {
    POST: (await import("@/app/api/checkout/route")).POST,
    orders: await import("@/lib/orders"),
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const f of [create, retrieve, expire]) f.mockClear();
  fake.sessions.clear();
  fake.byKey.clear();
  fake.next = null;
  fake.expireRace = false;
});

/** Pretend the stored session is past the moment we stop offering it (as if a day went by). */
const age = (orders: typeof import("@/lib/orders"), id: string) =>
  orders.updateOrder(id, (o) => ({ ...o, stripe: { ...o.stripe, expiresAt: Math.floor(Date.now() / 1000) - 1 } }));

describe("checkout while sales are closed (task 01)", () => {
  const closed: [string, Record<string, string>, string][] = [
    ["no Stripe key", { ...OPEN, STRIPE_SECRET_KEY: "" }, "payments_off"],
    ["no webhook secret", { ...OPEN, STRIPE_WEBHOOK_SECRET: "" }, "payments_off"],
    ["no shared order store", { ...OPEN, KV_REST_API_URL: "" }, "payments_off"],
    ["a placeholder support address", { ...OPEN, NEXT_PUBLIC_SUPPORT_EMAIL: "hello@example.com" }, "payments_off"],
    ["the kill switch", { ...OPEN, SALES_PAUSED: "1" }, "paused"],
  ];
  for (const [why, env, code] of closed) {
    it(`creates no payment with ${why}`, async () => {
      const { POST } = await route(env);
      const r = await POST(post(order));
      expect(r.status).toBe(503);
      expect((await r.json()).code).toBe(code);
      expect(create).not.toHaveBeenCalled();
    });
  }
});

describe("checkout when open (tasks 03, 04)", () => {
  it("refuses the pack while it is off, and missing consent", async () => {
    const { POST } = await route(OPEN);
    expect((await POST(post({ ...order, offer: "pack3" }))).status).toBe(400);
    expect((await POST(post({ ...order, consent: false }))).status).toBe(400);
    expect((await POST(post({ ...order, consentVersion: "old" }))).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps every scene in its place: a list that doesn't match the story is refused (Codex review, stage 3)", async () => {
    const { POST, orders } = await route(OPEN);
    expect((await POST(post({ ...order, sceneRefs: order.sceneRefs.filter(Boolean) }))).status).toBe(400); // compacted
    expect((await POST(post({ ...order, sceneRefs: order.sceneRefs.map(() => "") }))).status).toBe(400); // nothing painted
    expect(create).not.toHaveBeenCalled();
    const ok = await POST(post(order));
    const saved = await orders.getOrder((await ok.json()).orderId);
    expect(saved?.sceneRefs).toEqual(order.sceneRefs); // "" stays at position 2 for production to paint
  });

  it("sells at the catalogue price and sends Stripe no child data", async () => {
    const { POST } = await route(OPEN);
    const r = await POST(post(order));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.orderId).toMatch(/^ord_/);
    const [params, opts] = create.mock.calls[0] as unknown as CreateArgs;
    expect(params).toMatchObject({ mode: "payment", client_reference_id: body.orderId, metadata: { order_id: body.orderId, offer: "single" } });
    expect((params.line_items as { price_data: object }[])[0].price_data).toMatchObject({ unit_amount: 3900, currency: "usd" });
    const sent = JSON.stringify(params);
    for (const secret of ["Zorbalina", "photo-zz", "fal.media", "Dad"]) expect(sent).not.toContain(secret);
    expect(params.allow_promotion_codes).toBeUndefined();
    expect(opts.idempotencyKey).toBe(`checkout:${body.orderId}:1`);
  });

  it("takes payment only for the name the family heard and confirmed, and keeps that recording with the order (task 12)", async () => {
    const { POST, orders } = await route(OPEN);
    const refused = async (body: unknown) => {
      const r = await POST(post(body));
      return [r.status, (await r.json()).code];
    };
    const noCheck: Partial<typeof order> = { ...order };
    delete noCheck.nameCheck;
    expect((await POST(post(noCheck))).status).toBe(400); // an old page that never asked
    // A recording that says something else than the order: another spelling, another dedication, another name,
    // another preview, or one this server never made.
    expect(await refused({ ...order, nameCheck: { ...order.nameCheck, saying: "ZOR-bah" } })).toEqual([400, "name_check"]);
    expect(await refused({ ...order, nameCheck: { ...order.nameCheck, dedication: "For Zorbalina." } })).toEqual([400, "name_check"]);
    expect(await refused({ ...order, childName: "Zorba" })).toEqual([400, "name_check"]);
    expect(await refused({ ...order, draftId: "fedcba9876543210fedc" })).toEqual([400, "name_check"]);
    expect(await refused({ ...order, nameCheck: { ...order.nameCheck, recordingRef: "https://v3.fal.media/files/other.mp3" } })).toEqual([400, "name_check"]);
    // Words that can't be a spelling or a line of the movie.
    expect(await refused({ ...order, nameCheck: { ...order.nameCheck, saying: "Zor<b>" } })).toEqual([400, "name_check"]);
    expect(await refused({ ...order, nameCheck: { ...order.nameCheck, dedication: "Visit www.example.com" } })).toEqual([400, "name_check"]);
    expect(create).not.toHaveBeenCalled();

    // Phone punctuation is normalized the same way the recording was made.
    const ok = await POST(post({ ...order, nameCheck: { ...order.nameCheck, dedication: DEDICATION.replace("is", "is ") + " " } }));
    expect(ok.status).toBe(200);
    const saved = (await orders.getOrder((await ok.json()).orderId))!;
    expect(saved.nameCheck).toMatchObject({
      saying: SAYING,
      dedication: DEDICATION,
      recordingRef: RECORDINGS[0][1],
      voice: "George",
      lang: "en",
      heardAt: "2026-12-14T07:00:00.000Z",
    });
    expect(Date.parse(saved.nameCheck!.confirmedAt)).toBeGreaterThan(Date.parse(saved.nameCheck!.heardAt));
    const sent = JSON.stringify(create.mock.calls[0]);
    for (const secret of ["ZOR-ba", "with love", "dedication-1"]) expect(sent).not.toContain(secret);
  });

  it("stores a phone-typed name in its clean form, never sends it to Stripe or a URL, and refuses a non-name (Q02)", async () => {
    const { POST, orders } = await route(OPEN);
    const r = await POST(post({ ...order, childName: "  Анна-Мария  O’Brien ", nameCheck: { ...order.nameCheck, recordingRef: RECORDINGS[1][1] } }));
    expect(r.status).toBe(200);
    const { orderId, url } = await r.json();
    expect((await orders.getOrder(orderId))!.childName).toBe("Анна-Мария O'Brien");
    const sent = JSON.stringify(create.mock.calls[0]);
    for (const part of ["Анна", "Мария", "Brien", encodeURIComponent("Анна")]) {
      expect(sent).not.toContain(part);
      expect(String(url)).not.toContain(part);
    }
    const bad = await POST(post({ ...order, draftId: "fedcba9876543210fedc", childName: "Max😀" }));
    expect(bad.status).toBe(400);
  });

  it("a preview the family deleted can't be paid for: its open session is closed and checkout refuses it (Codex review, stage 4)", async () => {
    const { POST, orders } = await route(OPEN);
    const first = await (await POST(post(order))).json(); // checkout open in another tab
    const { erasePreview } = await import("@/lib/privacy");
    await erasePreview([], [], order.draftId);
    expect(expire).toHaveBeenCalledWith(first.url.split("/").pop());
    expect((await orders.getOrder(first.orderId))!.erasedAt).toBeTruthy();
    const again = await POST(post(order));
    expect(again.status).toBe(410);
    expect(await again.json()).toMatchObject({ code: "deleted" });
    expect(create).toHaveBeenCalledOnce(); // no new session for the deleted preview
  });

  it("a second click reuses the open session instead of creating another", async () => {
    const { POST } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    const b = await (await POST(post(order))).json();
    expect(b.url).toBe(a.url);
    expect(b.orderId).toBe(a.orderId);
    expect(create).toHaveBeenCalledOnce();
  });

  it("simultaneous clicks share one order and one idempotency key (so Stripe returns one session)", async () => {
    const { POST } = await route(OPEN);
    const all = await Promise.all([1, 2, 3].map(async () => (await POST(post(order))).json()));
    expect(new Set(all.map((x) => x.orderId)).size).toBe(1);
    const keys = new Set((create.mock.calls as unknown as CreateArgs[]).map(([, o]) => o.idempotencyKey));
    expect(keys.size).toBe(1);
    expect(new Set(all.map((x) => x.url)).size).toBe(1);
  });

  it("sends Stripe no time-based parameter, so a retry repeats the exact request", async () => {
    const { POST } = await route(OPEN);
    await POST(post(order));
    const [params] = create.mock.calls[0] as unknown as CreateArgs;
    expect(params.expires_at).toBeUndefined();
  });

  it("expires the old session at Stripe before it opens a replacement (no two payable sessions)", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await age(orders, a.orderId);
    const b = await (await POST(post(order))).json();
    expect(expire).toHaveBeenCalledWith("cs_test_1");
    expect(fake.sessions.get("cs_test_1")?.status).toBe("expired");
    expect(b.url).not.toBe(a.url);
    expect((create.mock.calls[1] as unknown as CreateArgs)[1].idempotencyKey).toBe(`checkout:${a.orderId}:2`);
    expect([...fake.sessions.values()].filter((x) => x.status === "open")).toHaveLength(1);
  });

  it("does not replace a session the family has already paid: it shows the order status instead", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    fake.sessions.get("cs_test_1")!.status = "complete";
    await age(orders, a.orderId);
    const b = await (await POST(post(order))).json();
    expect(b).toMatchObject({ orderId: a.orderId, status: "confirming", url: `/success?order=${a.orderId}` });
    expect(create).toHaveBeenCalledOnce();
  });

  it("notices a payment that lands while the old session is being expired", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await age(orders, a.orderId);
    fake.expireRace = true;
    const b = await (await POST(post(order))).json();
    expect(b.status).toBe("confirming");
    expect(create).toHaveBeenCalledOnce();
  });

  it("after a lost response, the retry repeats the same key and the same parameters and gets the same session", async () => {
    const { POST } = await route(OPEN);
    fake.next = "lost";
    expect((await POST(post(order))).status).toBe(502);
    const b = await (await POST(post({ ...order, email: "new@site.test" }))).json(); // the form may change meanwhile
    expect(b.url).toBe("https://checkout.stripe.test/cs_test_1");
    const [[p1, o1], [p2, o2]] = create.mock.calls as unknown as CreateArgs[];
    expect(o2.idempotencyKey).toBe(o1.idempotencyKey);
    expect(p2).toEqual(p1);
    expect(fake.sessions.size).toBe(1);
  });

  it("after Stripe refuses an attempt, the next click uses a fresh key (Stripe would repeat the refusal)", async () => {
    const { POST } = await route(OPEN);
    fake.next = "invalid";
    const r = await POST(post(order));
    expect(r.status).toBe(502);
    const b = await (await POST(post(order))).json();
    const keys = (create.mock.calls as unknown as CreateArgs[]).map(([, o]) => o.idempotencyKey);
    expect(keys).toEqual([`checkout:${b.orderId}:1`, `checkout:${b.orderId}:2`]);
    expect(b.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
  });

  it("a 409 (another request still running with this key) keeps the attempt and retries it (Codex review, stage 2 round 2)", async () => {
    const { POST } = await route(OPEN);
    fake.next = "busy";
    const r = await POST(post(order));
    expect(r.status).toBe(200);
    const b = await r.json();
    const keys = (create.mock.calls as unknown as CreateArgs[]).map(([, o]) => o.idempotencyKey);
    expect(keys).toEqual([`checkout:${b.orderId}:1`, `checkout:${b.orderId}:1`]);
    expect(fake.sessions.size).toBe(1);
  });

  it("after a failed bank payment the family can pay again with a fresh session (Codex review, stage 2 round 2)", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    fake.sessions.get("cs_test_1")!.status = "complete";
    // As if async_payment_failed arrived but the session were still stored (older order data).
    await orders.updateOrder(a.orderId, (o) => ({ ...o, status: "payment_failed", stripe: { ...o.stripe, failedSessions: ["cs_test_1"] } }));
    const b = await (await POST(post(order))).json();
    expect(b.url).toBe("https://checkout.stripe.test/cs_test_2");
    expect((create.mock.calls[1] as unknown as CreateArgs)[1].idempotencyKey).toBe(`checkout:${a.orderId}:2`);
  });

  it("keeps a waiting bank payment on its status page", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await orders.transition(a.orderId, ["checkout"], "payment_pending", "test");
    const b = await (await POST(post(order))).json();
    expect(b).toMatchObject({ status: "payment_pending", url: `/success?order=${a.orderId}` });
    expect(create).toHaveBeenCalledOnce();
  });

  it("sends an already paid order to its status page, never to a second payment", async () => {
    const { POST, orders } = await route(OPEN);
    const a = await (await POST(post(order))).json();
    await orders.transition(a.orderId, ["checkout"], "paid", "test");
    const b = await (await POST(post(order))).json();
    expect(b).toMatchObject({ orderId: a.orderId, status: "paid", url: `/success?order=${a.orderId}` });
    expect(create).toHaveBeenCalledOnce();
  });
});
