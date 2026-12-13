import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn(async () => ({ data: { id: "em_1" }, error: null })) }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { notifyPaid, paidEmail, studioEmail } from "@/lib/fulfil";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import type { Order } from "@/lib/orders";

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
  stripe: { sessionId: "cs", sessionUrl: "", expiresAt: 0, attempt: 1, paymentIntent: "pi", livemode: false },
  history: [],
};

beforeEach(() => setKvForTests(new MemoryKv()));
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  send.mockClear();
});

describe("after-payment emails (tasks 04, 07)", () => {
  it("the receipt states order, amount, deadline and the refund terms, with no promo", () => {
    const m = paidEmail(order, "https://site.test");
    expect(m.subject).toBe("Payment received · TM-CDEF-0123");
    expect(m.text).toContain("US$39 (USD)");
    expect(m.text).toContain("Tue, Dec 15, 2:00 PM UTC");
    expect(m.text).toContain("https://site.test/success?order=ord_0123456789abcdef0123");
    expect(m.text).toContain("within 14 days of delivery");
    expect(m.text).not.toMatch(/promo|discount|% off/i);
  });
  it("the studio's work order lists every photo and every scene (finding R3)", async () => {
    const m = await studioEmail(order);
    for (let i = 1; i <= 4; i++) expect(m.text).toContain(`Photo ${i}: https://v3.fal.media/files/p${i}.jpg`);
    for (let i = 1; i <= 6; i++) expect(m.text).toContain(`Scene ${i}: https://v3.fal.media/files/s${i}.jpg`);
    expect(m.text).toContain("Consent: version 2026-12-13");
  });
  it("sends nothing without an email provider (Preview deployments)", async () => {
    await notifyPaid(order);
    expect(send).not.toHaveBeenCalled();
  });
  it("sends each email at most once, even if called again", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Studio <studio@thatsme.test>");
    vi.stubEnv("ORDERS_EMAIL", "orders@thatsme.test");
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await notifyPaid(order);
    await notifyPaid(order);
    expect(send).toHaveBeenCalledTimes(2); // studio + customer, once each
    const to = (send.mock.calls as unknown as [{ to: string }][]).map(([a]) => a.to).sort();
    expect(to).toEqual(["orders@thatsme.test", "parent@site.test"]);
  });
});
