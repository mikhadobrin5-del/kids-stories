import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { getStory } from "@/lib/stories";

// A fake fal queue: each submit answers from a script (ok, an HTTP error = refused, or a network error = unknown).
const { script, submit, calls } = vi.hoisted(() => {
  const script: ("ok" | "http" | "net")[] = [];
  const calls: unknown[][] = [];
  let n = 0;
  const submit = async (...args: unknown[]) => {
    calls.push(args);
    const next = script.shift() ?? "ok";
    if (next === "http") throw Object.assign(new Error("Internal Server Error"), { status: 500 });
    if (next === "net") throw new Error("fetch failed");
    return { request_id: `req-${++n}` };
  };
  return { script, submit, calls };
});
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), falClient: () => ({ queue: { submit } }) }));

import { POST as avatar } from "@/app/api/preview/avatar/route";
import { POST as scenes } from "@/app/api/preview/scenes/route";
import { spentToday } from "@/lib/budget";

let ip = 0;
const post = (path: string, body: unknown) =>
  new Request(`https://site.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "site.test", origin: "https://site.test", "x-forwarded-for": `10.2.0.${++ip}` },
    body: JSON.stringify(body),
  });
const photo = "https://v3.fal.media/files/p.jpg";
const preview = { story: "dino-valley", avatarRef: "https://v3.fal.media/files/a.jpg", photoRefs: [photo] };
const n = getStory("dino-valley")!.scenes.length;

beforeEach(() => {
  setKvForTests(new MemoryKv());
  script.length = 0;
  calls.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  setKvForTests(null);
  vi.restoreAllMocks();
});

describe("partial batch failures keep paying for accepted jobs (Codex review, stage 1)", () => {
  it("one scene refused: the others are handed over and stay charged", async () => {
    script.push("ok", "ok", "ok", "http");
    const r = await scenes(post("/api/preview/scenes", preview));
    expect(r.status).toBe(200);
    const { jobs } = await r.json();
    expect(jobs).toHaveLength(n);
    expect(jobs.filter((j: { requestId: string }) => j.requestId === "")).toHaveLength(1);
    expect(await spentToday("free")).toBe(4 * (n - 1));
  });
  it("a network error is uncertain: its money stays reserved", async () => {
    script.push("net");
    await scenes(post("/api/preview/scenes", preview));
    expect(await spentToday("free")).toBe(4 * n);
  });
  it("every scene refused: 502 and nothing charged", async () => {
    script.push(...Array(n).fill("http"));
    const r = await scenes(post("/api/preview/scenes", preview));
    expect(r.status).toBe(502);
    expect(await spentToday("free")).toBe(0);
  });
  it("portrait variants: accepted ones are returned, refused ones refunded", async () => {
    script.push("ok", "http", "ok", "ok");
    const r = await avatar(post("/api/preview/avatar", { photoRefs: [photo], count: 4 }));
    expect(r.status).toBe(200);
    expect((await r.json()).requestIds).toHaveLength(3);
    expect(await spentToday("studio")).toBe(12);
  });
});

describe("fal call options (task 06)", () => {
  it("every generated file expires on fal after 30 days, and tags carry no child data", async () => {
    await scenes(post("/api/preview/scenes", { ...preview, childName: "Zorbalina" }));
    expect(calls.length).toBe(n);
    for (const [, opts] of calls) {
      expect(opts).toMatchObject({ storageSettings: { expiresIn: "30d" }, tags: { kind: "scene", pot: "free" } });
      expect(JSON.stringify((opts as { tags: object }).tags)).not.toContain("Zorbalina");
    }
  });
});
