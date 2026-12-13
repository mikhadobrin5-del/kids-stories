import { describe, expect, it, vi } from "vitest";
import { MemoryKv, RestKv, kvCredentials } from "@/lib/kv";

describe("MemoryKv", () => {
  it("counts, expires and sets only if absent", async () => {
    vi.useFakeTimers();
    const kv = new MemoryKv();
    expect(await kv.incrBy("c", 5, 10)).toBe(5);
    expect(await kv.incrBy("c", -2, 10)).toBe(3);
    vi.advanceTimersByTime(11_000);
    expect(await kv.get("c")).toBeNull();
    expect(await kv.set("k", "a", { onlyIfAbsent: true })).toBe(true);
    expect(await kv.set("k", "b", { onlyIfAbsent: true })).toBe(false);
    expect(await kv.get("k")).toBe("a");
    await kv.del("k");
    expect(await kv.get("k")).toBeNull();
    vi.useRealTimers();
  });
});

describe("compare-and-set", () => {
  it("writes or deletes only when the value is the expected one", async () => {
    const kv = new MemoryKv();
    expect(await kv.cas("k", null, "a")).toBe(true);
    expect(await kv.cas("k", "x", null)).toBe(false);
    expect(await kv.get("k")).toBe("a");
    expect(await kv.cas("k", "a", null)).toBe(true);
    expect(await kv.get("k")).toBeNull();
  });
  it("RestKv flags a delete to the script", async () => {
    const fetcher = vi.fn(async () => Response.json([{ result: 1 }]));
    const kv = new RestKv("https://kv.test", "tok", fetcher as unknown as typeof fetch);
    await kv.cas("k", "a", null);
    await kv.cas("k", null, "b");
    const args = fetcher.mock.calls.map((c) => (JSON.parse(String((c as unknown as [string, RequestInit])[1].body)) as string[][])[0].slice(2));
    expect(args).toEqual([
      ["1", "k", "1", "a", "", "1"],
      ["1", "k", "0", "", "b", "0"],
    ]);
  });
});

describe("apply (atomic counted-once steps)", () => {
  const steps = [
    { once: { key: "counted:x", value: "1", ttlSeconds: 60 }, incr: [{ key: "c:a", by: 5, ttlSeconds: 600 }, { key: "c:n", by: 1, ttlSeconds: 600 }] },
    { incr: [{ key: "c:cost", by: -2, ttlSeconds: 600 }] },
  ];
  it("MemoryKv runs a marked step once and an unmarked one every time", async () => {
    const kv = new MemoryKv();
    expect(await kv.apply(steps)).toEqual([true, true]);
    expect(await kv.apply(steps)).toEqual([false, true]);
    expect([await kv.get("c:a"), await kv.get("c:n"), await kv.get("c:cost"), await kv.get("counted:x")]).toEqual(["5", "1", "-4", "1"]);
  });
  it("RestKv sends one script with every key and its arguments", async () => {
    const fetcher = vi.fn(async () => Response.json([{ result: [1, 0] }]));
    const kv = new RestKv("https://kv.test", "tok", fetcher as unknown as typeof fetch);
    expect(await kv.apply(steps)).toEqual([true, false]);
    const [cmd] = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as string[][];
    expect(cmd[0]).toBe("EVAL");
    expect(cmd.slice(2)).toEqual(["4", "counted:x", "c:a", "c:n", "c:cost", "2", "0", "1", "1", "60", "2", "5", "600", "1", "600", "0", "0", "1", "-2", "600"]);
  });
  it("a step with `when` runs only while that key holds that value", async () => {
    const kv = new MemoryKv();
    const guarded = [
      { when: { key: "mark", value: "1" }, once: { key: "undone", value: "1", ttlSeconds: 60 }, incr: [{ key: "c", by: -1, ttlSeconds: 600 }] },
      { once: { key: "mark", value: "failed", ttlSeconds: 60 }, incr: [] },
    ];
    expect(await kv.apply(guarded)).toEqual([false, true]); // no mark yet: nothing taken back, the mark is set
    expect([await kv.get("c"), await kv.get("undone"), await kv.get("mark")]).toEqual([null, null, "failed"]);
    const other = new MemoryKv();
    await other.set("mark", "1");
    expect(await other.apply(guarded)).toEqual([true, false]);
    expect(await other.apply(guarded)).toEqual([false, false]); // once
    expect([await other.get("c"), await other.get("mark")]).toEqual(["-1", "1"]);
    const fetcher = vi.fn(async () => Response.json([{ result: [0, 1] }]));
    await new RestKv("https://kv.test", "tok", fetcher as unknown as typeof fetch).apply(guarded);
    const [cmd] = JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as string[][];
    expect(cmd.slice(2)).toEqual(["4", "mark", "undone", "c", "mark", "2", "1", "1", "1", "1", "60", "1", "-1", "600", "0", "1", "failed", "60", "0"]);
  });
});

describe("RestKv", () => {
  it("speaks the Upstash pipeline API and keeps the first TTL of a counter", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      void url;
      const cmds = JSON.parse(String(init?.body)) as string[][];
      return Response.json(cmds.map((c) => ({ result: c[0] === "INCRBY" ? 7 : c[0] === "GET" ? "x" : "OK" })));
    });
    const kv = new RestKv("https://kv.test/", "tok", fetcher as unknown as typeof fetch);
    expect(await kv.incrBy("budget:free:2026-12-13", 7, 172800)).toBe(7);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://kv.test/pipeline");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init?.body))).toEqual([
      ["SET", "budget:free:2026-12-13", "0", "EX", "172800", "NX"],
      ["INCRBY", "budget:free:2026-12-13", "7"],
    ]);
    expect(await kv.get("k")).toBe("x");
    expect(await kv.set("k", "v", { onlyIfAbsent: true, ttlSeconds: 60 })).toBe(true);
    expect(JSON.parse(String(fetcher.mock.calls[2][1]?.body))).toEqual([["SET", "k", "v", "EX", "60", "NX"]]);
  });
  it("throws on errors so callers can fall back", async () => {
    const kv = new RestKv("https://kv.test", "tok", (async () => Response.json([{ error: "WRONGTYPE" }])) as unknown as typeof fetch);
    await expect(kv.get("k")).rejects.toThrow("WRONGTYPE");
    const down = new RestKv("https://kv.test", "tok", (async () => new Response("", { status: 500 })) as unknown as typeof fetch);
    await expect(down.get("k")).rejects.toThrow("kv 500");
  });
});

describe("kvCredentials", () => {
  const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;
  it("needs both the URL and the token, from either naming scheme", () => {
    expect(kvCredentials(env({}))).toBeNull();
    expect(kvCredentials(env({ KV_REST_API_URL: "https://kv.test" }))).toBeNull();
    expect(kvCredentials(env({ KV_REST_API_URL: "https://kv.test", KV_REST_API_TOKEN: "t" }))).toEqual({ url: "https://kv.test", token: "t" });
    expect(kvCredentials(env({ UPSTASH_REDIS_REST_URL: "https://u.test", UPSTASH_REDIS_REST_TOKEN: "u" }))).toEqual({ url: "https://u.test", token: "u" });
  });
});
