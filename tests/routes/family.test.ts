import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as find } from "@/app/api/orders/find/route";
import { DELETE, GET } from "@/app/api/family/route";
import { POST as open } from "@/app/api/family/open/route";
import { issueCredit } from "@/lib/credits";
import { familyLink } from "@/lib/family";
import { familyEmail } from "@/lib/fulfil";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { FAMILY_LINKS_PER_DAY, indexOrderEmail } from "@/lib/lookup";
import { type OrderContent, getOrder, orderForDraft, transition, updateOrder } from "@/lib/orders";

vi.mock("@/lib/background", () => ({ runAfterResponse: vi.fn() }));
vi.mock("@/lib/offers", async (original) => ({ ...(await original<typeof import("@/lib/offers")>()), FAMILY_ENABLED: true }));

const content: OrderContent = {
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  age: 4,
  relationship: "Mom",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/photo.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg", "", "https://v3.fal.media/files/s3.jpg"],
};

let ip = 0;
const req = (method: string, body?: unknown, cookie = "") =>
  new Request("https://site.test/api/family", {
    method,
    headers: { origin: "https://site.test", host: "site.test", "x-forwarded-for": `10.0.2.${++ip}`, "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const paidOrder = async (draft: string, more: Partial<OrderContent> = {}) => {
  const c = { ...content, ...more };
  const { id } = await orderForDraft(draft, c, "v1");
  await transition(id, ["checkout"], "paid", "test");
  await indexOrderEmail(id, c.email);
  return id;
};
const signIn = async (email = content.email) => {
  const r = await open(req("POST", { k: await familyLink(email) }));
  return { status: r.status, cookie: (r.headers.get("set-cookie") ?? "").split(";")[0], header: r.headers.get("set-cookie") ?? "" };
};
const items = async (cookie: string) => (await (await GET(req("GET", undefined, cookie))).json()).items as { child: string; watch: string; stage: string; code: unknown; pictures: { url: string }[] }[];

let id = "";
beforeEach(async () => {
  setKvForTests(new MemoryKv());
  id = await paidOrder("0123456789abcdef0123");
});
afterEach(() => setKvForTests(null));

describe("My movies: signing in", () => {
  it("emails one link for all the family's orders, says the same to a stranger, and stops after a few a day", async () => {
    const second = await paidOrder("0123456789abcdef9999", { story: "ocean-quest" });
    const yes = await find(req("POST", { email: "Parent@site.test" }));
    const no = await find(req("POST", { email: "nobody@site.test" }));
    expect([yes.status, await yes.text()]).toEqual([no.status, await no.text()]);
    for (let i = 0; i < FAMILY_LINKS_PER_DAY + 3; i++) await find(req("POST", { email: content.email }));
    const owed = await Promise.all([id, second].map(async (x) => (await getOrder(x))!.outbox.filter((m) => m.kind === "customer-family").length));
    expect(owed.sort()).toEqual([0, FAMILY_LINKS_PER_DAY]);
    expect((await getOrder(id))!.outbox.some((m) => m.kind === "customer-lookup")).toBe(false);
  });

  it("sends the link only to the order's own address, and never the child's name", async () => {
    const mail = (await familyEmail((await getOrder(id))!, "https://site.test"))!;
    expect(mail.to).toBe(content.email);
    expect(mail.text).toMatch(/https:\/\/site\.test\/family\?k=[\w-]{32}\n/);
    expect(mail.subject + mail.text).not.toContain("Zorbalina");
  });

  it("opens once: a used, unknown or malformed link gives no session", async () => {
    const k = await familyLink(content.email);
    const both = await Promise.all([open(req("POST", { k })), open(req("POST", { k }))]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 410]);
    for (const bad of [k, "x".repeat(32), "", 7]) {
      const r = await open(req("POST", { k: bad }));
      expect(r.status).toBe(410);
      expect(r.headers.get("set-cookie")).toBeNull();
    }
    expect((await signIn()).header).toMatch(/HttpOnly; SameSite=Lax/);
  });

  it("shows nothing without a session, and nothing after signing out", async () => {
    expect((await GET(req("GET"))).status).toBe(401);
    expect((await GET(req("GET", undefined, `tmm_family=${"x".repeat(32)}`))).status).toBe(401);
    const { cookie } = await signIn();
    expect((await GET(req("GET", undefined, cookie))).status).toBe(200);
    expect((await DELETE(req("DELETE", undefined, cookie))).headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await GET(req("GET", undefined, cookie))).status).toBe(401);
  });
});

describe("My movies: what the family sees", () => {
  it("its own orders only, with their pictures but never the photos or the email", async () => {
    await paidOrder("ffffffffffffffffffff", { email: "other@site.test", childName: "Max" });
    const { cookie } = await signIn();
    const list = await items(cookie);
    expect(list.map((x) => x.child)).toEqual(["Zorbalina"]);
    expect(list[0].pictures.map((p) => p.url)).toEqual([content.sceneRefs[0], content.sceneRefs[2]]);
    expect(list[0]).toMatchObject({ stage: "making", watch: "" });
    const raw = JSON.stringify(list);
    expect(raw).not.toContain("photo.jpg");
    expect(raw).not.toContain(content.email);
  });

  it("the movie's link once it is delivered, and not after the link was revoked", async () => {
    const { cookie } = await signIn();
    const set = (revokedAt: string | null) =>
      updateOrder(id, (o) => ({ ...o, status: "delivered", delivery: { token: "t".repeat(32), createdAt: "2026-12-24T00:00:00Z", revokedAt } }));
    await set(null);
    expect((await items(cookie))[0]).toMatchObject({ stage: "ready", watch: `/watch?t=${"t".repeat(32)}` });
    await set("2026-12-24T01:00:00Z");
    expect((await items(cookie))[0]).toMatchObject({ stage: "making", watch: "" });
  });

  it("a pack's code only while it still pays for a movie", async () => {
    const { cookie } = await signIn();
    const shown = async (code: string, days: number, revokedAt: string | null = null) => {
      await issueCredit(code, {
        v: 1, kind: "pack", movies: 3, used: [{ order: id, at: "2026-01-01T00:00:00Z" }], email: content.email, source: id,
        paidAt: "2026-01-01T00:00:00Z", expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(), remindedAt: null, revokedAt, livemode: false,
      });
      await updateOrder(id, (o) => ({ ...o, credit: { code } }));
      return (await items(cookie))[0].code;
    };
    expect(await shown("PK-AAAA-AAAA-AAAA", 1)).toEqual({ value: "PK-AAAA-AAAA-AAAA", left: 2 });
    expect(await shown("PK-BBBB-BBBB-BBBB", 1, "2026-02-01T00:00:00Z")).toBeNull();
    expect(await shown("PK-CCCC-CCCC-CCCC", -1)).toBeNull();
  });

  it("nothing of an order that was refunded or erased, even in an open session", async () => {
    const { cookie } = await signIn();
    await updateOrder(id, (o) => ({ ...o, status: "refunded" }));
    expect(await items(cookie)).toEqual([]);
    await updateOrder(id, (o) => ({ ...o, status: "paid", erasedAt: "2026-12-24T00:00:00Z" }));
    expect(await items(cookie)).toEqual([]);
  });
});
