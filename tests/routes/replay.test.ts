import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spentToday } from "@/lib/budget";
import { MemoryKv, setKvForTests } from "@/lib/kv";

// Audit check Q03: the network drops after a paid request went out, or the tab is reloaded. A repeat with the same
// request key gets the first answer: no new job at fal, no new spend from the daily budget.

const fal = vi.hoisted(() => ({ n: 0, gate: null as null | Promise<void>, fail: 0 }));
vi.mock("@/lib/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai")>()),
  falClient: () => ({
    queue: {
      submit: async () => {
        await fal.gate;
        if (fal.fail > 0) {
          fal.fail--;
          throw Object.assign(new Error("fal is busy"), { status: 503 });
        }
        return { request_id: `0f0e0d0c-cccc-2222-3333-${String(++fal.n).padStart(12, "0")}` };
      },
    },
  }),
}));

import { POST as clip } from "@/app/api/preview/clip/route";

const DRAFT = "0123456789abcdef0123";
let ip = 0;
const send = (key = "", draft = DRAFT) =>
  clip(
    new Request("https://site.test/api/preview/clip", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "site.test",
        origin: "https://site.test",
        "x-forwarded-for": `10.2.0.${++ip}`,
        "x-draft": draft,
        ...(key ? { "x-request-key": key } : {}),
      },
      body: JSON.stringify({ story: "dino-valley", scene: "map", imageRef: "https://v3.fal.media/files/a.jpg" }),
    }),
  );

beforeEach(() => {
  setKvForTests(new MemoryKv());
  fal.n = 0;
  fal.gate = null;
  fal.fail = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.restoreAllMocks();
});

describe("a repeated paid request (Q03)", () => {
  const KEY = crypto.randomUUID();

  it("gets the first answer again: one job at fal, one charge", async () => {
    const first = await (await send(KEY)).json();
    const again = await send(KEY); // the answer to the first was lost: the page sends it again
    expect(again.status).toBe(200);
    expect(again.headers.get("x-replayed")).toBe("1");
    expect((await again.json()).requestId).toBe(first.requestId);
    expect(fal.n).toBe(1);
    const spent = await spentToday("free");
    expect(spent).toBeGreaterThan(0);
    await send(KEY);
    expect(await spentToday("free")).toBe(spent);
  });

  it("a new request (new key), another draft or no key at all is a new job", async () => {
    await send(KEY);
    await send(crypto.randomUUID());
    await send(KEY, "fedcba9876543210fedc");
    await send();
    expect(fal.n).toBe(4);
  });

  it("an error isn't kept: the repeat runs again", async () => {
    fal.fail = 1;
    expect((await send(KEY)).status).toBe(502);
    const r = await send(KEY);
    expect(r.status).toBe(200);
    expect(r.headers.get("x-replayed")).toBeNull();
    expect(fal.n).toBe(1);
  });

  it("a repeat while the first is still running is asked to wait, not run twice", async () => {
    let open = () => {};
    fal.gate = new Promise<void>((r) => (open = r));
    const first = send(KEY);
    await new Promise((r) => setTimeout(r, 0));
    const second = await send(KEY);
    expect(second.status).toBe(409);
    open();
    expect((await first).status).toBe(200);
    expect(fal.n).toBe(1);
  });
});
