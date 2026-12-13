import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));
const { toUrl } = vi.hoisted(() => ({ toUrl: vi.fn() }));
vi.mock("@/lib/storage", async (original) => ({ ...(await original<typeof import("@/lib/storage")>()), toUrl }));

import { MAX_ATTEMPTS, delayEmail, flushOutbox, movieEmail, paidEmail, refundEmail, studioEmail } from "@/lib/fulfil";
import { MemoryKv, kv, setKvForTests } from "@/lib/kv";
import { type Order, getOrder, outboxItem } from "@/lib/orders";

const order: Order = {
  v: 1,
  id: "ord_0123456789abcdef0123",
  draftId: "d",
  status: "paid",
  story: "christmas-helper",
  offer: "single",
  childName: "Zorbalina",
  age: 2,
  relationship: "Mom",
  look: "real",
  email: "parent@site.test",
  photoRefs: [1, 2, 3, 4].map((i) => `https://v3.fal.media/files/p${i}.jpg`),
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: [1, 2, 3, 4, 5, 6].map((i) => `https://v3.fal.media/files/s${i}.jpg`),
  amountCents: 3900,
  currency: "usd",
  consent: { version: "2026-12-13", at: "2026-12-13T14:00:00.000Z" },
  createdAt: "2026-12-13T14:00:00.000Z",
  updatedAt: "2026-12-13T14:00:00.000Z",
  paidAt: "2026-12-13T14:00:00.000Z",
  dueAt: "2026-12-15T14:00:00.000Z",
  stripe: { sessionId: "cs", sessionUrl: "", expiresAt: 0, attempt: 1, pending: null, paymentIntent: "pi", livemode: false, paidSession: "cs", duplicates: [], failedSessions: [] },
  outbox: [outboxItem("studio-new-order"), outboxItem("customer-paid")],
  history: [],
};

const ok = { data: { id: "em_1" }, error: null };
const store = async () => kv().set(`order:${order.id}`, JSON.stringify(order));
const item = async (kind: string) => (await getOrder(order.id))!.outbox.find((x) => x.kind === kind)!;
const mailEnv = () => {
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("EMAIL_FROM", "Studio <studio@thatsme.test>");
  vi.stubEnv("ORDERS_EMAIL", "orders@thatsme.test");
};

beforeEach(async () => {
  setKvForTests(new MemoryKv());
  await store();
  send.mockReset();
  send.mockResolvedValue(ok);
  toUrl.mockReset();
  toUrl.mockImplementation(async (ref: string) => ref);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("order emails (tasks 04, 07)", () => {
  it("the receipt states order, amount, deadline and the refund terms, with no promo", () => {
    const m = paidEmail(order, "https://site.test");
    expect(m.subject).toBe("Payment received · TM-CDEF-0123");
    expect(m.text).toContain("US$39 (USD)");
    expect(m.text).toContain("Tue, Dec 15, 2:00 PM UTC");
    expect(m.text).toContain("https://site.test/success?order=ord_0123456789abcdef0123");
    expect(m.text).toContain("within 14 days of delivery");
    expect(m.text).not.toMatch(/promo|discount|% off/i);
  });
  it("no email subject carries the child's name (Q02)", async () => {
    const named: Order = {
      ...order,
      childName: "Анна-Мария O'Brien",
      delivery: { token: "tok", createdAt: order.createdAt, revokedAt: null },
      refunds: [{ id: "re_1", amountCents: 3900, currency: "usd", status: "succeeded", at: order.createdAt }],
      outbox: [...order.outbox, outboxItem("customer-delivered", "customer-delivered:v1"), outboxItem("customer-refunded", "customer-refunded:re_1")],
    };
    const mails = [
      paidEmail(named, "https://site.test"),
      await studioEmail(named),
      movieEmail(named, named.outbox.at(-2)!),
      movieEmail(named, outboxItem("customer-link", "customer-link:1")),
      delayEmail(named),
      refundEmail(named, named.outbox.at(-1)!),
    ];
    for (const m of mails) {
      expect(m).not.toBeNull();
      expect(m!.subject).not.toContain("Анна");
      expect(m!.subject).not.toContain("Brien");
    }
    expect(mails[2]!.text).toContain("Анна-Мария O'Brien's movie"); // the body may greet the family by it
  });

  it("the studio's work order lists every photo and every scene (finding R3)", async () => {
    const m = await studioEmail(order);
    for (let i = 1; i <= 4; i++) expect(m.text).toContain(`Photo ${i}: https://v3.fal.media/files/p${i}.jpg`);
    for (let i = 1; i <= 6; i++) expect(m.text).toContain(`Scene ${i}: https://v3.fal.media/files/s${i}.jpg`);
    expect(m.text).toContain("Consent: version 2026-12-13");
  });
  it("sends nothing without an email provider, and keeps the emails owed", async () => {
    expect(await flushOutbox(order.id)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect((await item("customer-paid")).status).toBe("pending");
  });
  it("sends each owed email once, with a provider idempotency key", async () => {
    mailEnv();
    expect(await flushOutbox(order.id)).toBe(2);
    expect(await flushOutbox(order.id)).toBe(0);
    expect(send).toHaveBeenCalledTimes(2);
    const calls = send.mock.calls as unknown as [{ to: string }, { idempotencyKey: string }][];
    expect(calls.map(([m]) => m.to).sort()).toEqual(["orders@thatsme.test", "parent@site.test"]);
    expect(calls.map(([, o]) => o.idempotencyKey).sort()).toEqual([`${order.id}:customer-paid`, `${order.id}:studio-new-order`]);
    expect((await item("customer-paid")).status).toBe("sent");
  });
  it("simultaneous flushes still send each email once (lease)", async () => {
    mailEnv();
    await Promise.all([flushOutbox(order.id), flushOutbox(order.id), flushOutbox(order.id)]);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("a failed send stays owed and is retried by the next flush (Codex review, stage 2)", async () => {
    mailEnv();
    send.mockResolvedValueOnce({ data: null, error: { message: "rate limited" } }).mockRejectedValueOnce(new Error("network down"));
    expect(await flushOutbox(order.id)).toBe(0);
    const a = await item("studio-new-order");
    expect(a).toMatchObject({ status: "pending", attempts: 1, lastError: "rate limited" });
    expect((await item("customer-paid")).lastError).toBe("network down");
    expect(await flushOutbox(order.id)).toBe(2);
    expect((await item("studio-new-order")).status).toBe("sent");
  });
  it("a retry sends the very same message, even when links would be signed afresh (Codex review, stage 2 round 3)", async () => {
    mailEnv();
    let n = 0;
    toUrl.mockImplementation(async (ref: string) => `${ref}?sig=${++n}`);
    send.mockResolvedValueOnce({ data: null, error: { message: "socket hang up" } });
    await flushOutbox(order.id);
    expect((await item("studio-new-order")).status).toBe("pending");
    await flushOutbox(order.id);
    const studio = (send.mock.calls as unknown as [{ to: string; text: string }, { idempotencyKey: string }][]).filter(
      ([, o]) => o.idempotencyKey === `${order.id}:studio-new-order`,
    );
    expect(studio).toHaveLength(2);
    expect(studio[1][0]).toEqual(studio[0][0]);
    expect((await item("studio-new-order"))).toMatchObject({ status: "sent", mail: null });
  });
  it("gives up after the last attempt and says so", async () => {
    mailEnv();
    send.mockResolvedValue({ data: null, error: { message: "invalid recipient" } });
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await flushOutbox(order.id);
    expect(send).toHaveBeenCalledTimes(MAX_ATTEMPTS * 2);
    expect((await item("customer-paid")).status).toBe("failed");
  });
  it("retries an item whose sender crashed mid-send, once its lease runs out", async () => {
    mailEnv();
    const stuck = { ...order, outbox: [{ ...outboxItem("customer-paid"), status: "sending" as const, attempts: 1, leaseUntil: Date.now() - 1 }] };
    await kv().set(`order:${order.id}`, JSON.stringify(stuck));
    expect(await flushOutbox(order.id)).toBe(1);
  });
});
