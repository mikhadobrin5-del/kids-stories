import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/orders/find/route";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { indexOrderEmail } from "@/lib/lookup";
import { type OrderContent, getOrder, orderForDraft, transition } from "@/lib/orders";

vi.mock("@/lib/background", () => ({ runAfterResponse: vi.fn() }));

const content: OrderContent = {
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  age: 4,
  relationship: "Mom",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: [],
};

let ip = 0;
const post = (body: unknown) =>
  POST(
    new Request("https://site.test/api/orders/find", {
      method: "POST",
      headers: { origin: "https://site.test", host: "site.test", "x-forwarded-for": `10.0.1.${++ip}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

let id = "";
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  id = (await orderForDraft("0123456789abcdef0123", content, "v1")).id;
  await transition(id, ["checkout"], "paid", "test");
  await indexOrderEmail(id, content.email);
});
afterEach(() => setKvForTests(null));

describe("POST /api/orders/find (task 09)", () => {
  it("answers the same for an address with an order and one without, and shows nothing of the order", async () => {
    const yes = await post({ email: "parent@site.test" });
    const no = await post({ email: "nobody@site.test" });
    expect(yes.status).toBe(200);
    expect(no.status).toBe(200);
    const a = await yes.text();
    expect(a).toBe(await no.text());
    expect(a).not.toContain(id);
    expect((await getOrder(id))!.outbox.filter((x) => x.kind === "customer-lookup")).toHaveLength(1);
  });

  it("refuses what isn't an email address, and other sites", async () => {
    expect((await post({ email: "not an address" })).status).toBe(400);
    expect((await post({})).status).toBe(400);
    const cross = await POST(
      new Request("https://site.test/api/orders/find", {
        method: "POST",
        headers: { origin: "https://evil.test", host: "site.test", "x-forwarded-for": "9.9.9.9", "content-type": "application/json" },
        body: JSON.stringify({ email: "parent@site.test" }),
      }),
    );
    expect(cross.status).toBe(403);
  });
});
