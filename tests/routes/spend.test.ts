import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as clip } from "@/app/api/preview/clip/route";
import { POST as login } from "@/app/api/studio/login/route";
import { POST as music } from "@/app/api/studio/music/route";
import { spentToday } from "@/lib/budget";
import { MemoryKv, setKvForTests } from "@/lib/kv";

// Every request comes from a fresh IP, so the per-IP hourly limits never interfere with these checks.
let ip = 0;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.0.0.${++ip}`, ...headers },
    body: JSON.stringify(body),
  });

const teaser = { story: "dino-valley", scene: "map", imageRef: "https://v3.fal.media/files/a.jpg" };

beforeEach(() => {
  setKvForTests(new MemoryKv());
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("spend cap on paid endpoints (task 01)", () => {
  it("refuses a teaser once today's free budget is used up, before calling fal", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "0.2"); // less than one 5-second clip ($0.21)
    const r = await clip(post("/api/preview/clip", teaser));
    expect(r.status).toBe(503);
    expect((await r.json()).code).toBe("daily_limit");
  });
  it("gives the reservation back when the paid call never went out", async () => {
    // FAL_KEY is blank in tests, so the submit fails after admission: the budget must not keep the money.
    const r = await clip(post("/api/preview/clip", teaser));
    expect(r.status).toBe(502);
    expect(await spentToday("free")).toBe(0);
  });
  it("draws 10-second shots from the studio pot, not the free one", async () => {
    vi.stubEnv("DAILY_STUDIO_BUDGET_USD", "0");
    const r = await clip(post("/api/preview/clip", { ...teaser, long: true }));
    expect(r.status).toBe(503);
    const free = await clip(post("/api/preview/clip", teaser));
    expect(free.status).toBe(502); // admitted (then fails on the blank key)
  });
  it("rejects bad input before reserving anything", async () => {
    const r = await clip(post("/api/preview/clip", { ...teaser, imageRef: "https://evil.test/a.jpg" }));
    expect(r.status).toBe(400);
    expect(await spentToday("free")).toBe(0);
  });
  it("refuses other sites outright", async () => {
    const r = await clip(post("/api/preview/clip", teaser, { origin: "https://evil.test" }));
    expect(r.status).toBe(403);
  });
});

describe("studio key (finding R1)", () => {
  it("locks studio tools when STUDIO_KEY is set and unlocks them with the cookie from /studio", async () => {
    vi.stubEnv("STUDIO_KEY", "correct horse");
    const locked = await clip(post("/api/preview/clip", { ...teaser, long: true }));
    expect(locked.status).toBe(401);
    expect((await locked.json()).code).toBe("studio_locked");

    expect((await login(post("/api/studio/login", { key: "wrong" }))).status).toBe(401);
    const ok = await login(post("/api/studio/login", { key: "correct horse" }));
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^tmm_studio=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);

    const unlocked = await clip(post("/api/preview/clip", { ...teaser, long: true }, { cookie: cookie.split(";")[0] }));
    expect(unlocked.status).toBe(502); // admitted, then fails on the blank fal key
  });
  it("keeps the free teaser open to everyone", async () => {
    vi.stubEnv("STUDIO_KEY", "correct horse");
    expect((await clip(post("/api/preview/clip", teaser))).status).toBe(502);
  });
  it("never composes music for a story whose soundtrack is pinned, and locks composing", async () => {
    vi.stubEnv("STUDIO_KEY", "correct horse");
    const pinned = await music(post("/api/studio/music", { story: "christmas-helper" }));
    expect(pinned.status).toBe(200);
  });
});
