import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyCapCents, notSubmitted, release, reserve, spentToday } from "@/lib/budget";
import { type Kv, MemoryKv, fallbackKv, setKvForTests } from "@/lib/kv";

const day = new Date("2026-12-13T12:00:00Z");

beforeEach(() => {
  setKvForTests(new MemoryKv());
  fallbackKv.clear();
});
afterEach(() => {
  setKvForTests(null);
  vi.unstubAllEnvs();
});

describe("daily budget (task 01)", () => {
  it("has a default ceiling per pot and reads the env", () => {
    expect(dailyCapCents("free")).toBe(1000);
    expect(dailyCapCents("studio")).toBe(1500);
    vi.stubEnv("DAILY_BUDGET_USD", "2.5");
    expect(dailyCapCents("free")).toBe(250);
    vi.stubEnv("DAILY_BUDGET_USD", "0");
    expect(dailyCapCents("free")).toBe(0);
  });
  it("reserves until the ceiling, then refuses without counting the refused call", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    expect(await reserve("free", 60, day)).not.toBeNull();
    expect(await reserve("free", 60, day)).toBeNull();
    expect(await spentToday("free", day)).toBe(60);
    expect(await reserve("free", 40, day)).not.toBeNull();
    expect(await spentToday("free", day)).toBe(100);
  });
  it("keeps pots apart and starts fresh the next day", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    expect(await reserve("free", 100, day)).not.toBeNull();
    expect(await reserve("studio", 100, day)).not.toBeNull();
    expect(await reserve("free", 1, day)).toBeNull();
    expect(await reserve("free", 1, new Date("2026-12-14T00:00:01Z"))).not.toBeNull();
  });
  it("gives back a reservation for a call that never went out, at most once and at most what was reserved", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    const r = (await reserve("free", 100, day))!;
    await release(r, 30);
    expect(await spentToday("free", day)).toBe(70);
    await release(r);
    await release(r);
    expect(await spentToday("free", day)).toBe(0);
    expect(await reserve("free", 100, day)).not.toBeNull();
  });
  it("gives money back to the day it was reserved on, even after midnight (Codex review, stage 1)", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    const r = (await reserve("free", 100, new Date("2026-12-13T23:59:59Z")))!;
    vi.useFakeTimers({ now: new Date("2026-12-14T00:00:05Z"), toFake: ["Date"] });
    await release(r);
    vi.useRealTimers();
    expect(await spentToday("free", new Date("2026-12-13T12:00:00Z"))).toBe(0);
    expect(await spentToday("free", new Date("2026-12-14T12:00:00Z"))).toBe(0);
    expect(await reserve("free", 100, new Date("2026-12-14T12:00:00Z"))).not.toBeNull();
    expect(await reserve("free", 1, new Date("2026-12-14T12:00:00Z"))).toBeNull();
  });
  it("gives money back to the store that took it (Codex review, stage 1)", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    const shared = new MemoryKv();
    let down = true;
    const flaky: Kv = {
      shared: true,
      incrBy: (k, b, t) => (down ? Promise.reject(new Error("down")) : shared.incrBy(k, b, t)),
      get: (k) => shared.get(k),
      set: (k, v, o) => shared.set(k, v, o),
      del: (k) => shared.del(k),
      cas: (k, e, n) => shared.cas(k, e, n),
      apply: (st) => shared.apply(st),
    };
    setKvForTests(flaky);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = (await reserve("free", 100, day))!; // taken from the local fallback while Redis is down
    down = false; // Redis is back before the refund
    await release(r);
    expect(await shared.get(`budget:free:2026-12-13`)).toBeNull(); // shared counter untouched, never negative
  });
  it("a closed pot refuses everything", async () => {
    vi.stubEnv("DAILY_STUDIO_BUDGET_USD", "0");
    expect(await reserve("studio", 1, day)).toBeNull();
  });
  it("only an HTTP error from fal proves a job was not submitted", () => {
    expect(notSubmitted(Object.assign(new Error("Unprocessable"), { status: 422 }))).toBe(true);
    expect(notSubmitted(new Error("fetch failed"))).toBe(false);
    expect(notSubmitted(null)).toBe(false);
  });
  it("falls back to a local counter when the shared store is down", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    const broken: Kv = {
      shared: true,
      incrBy: () => Promise.reject(new Error("down")),
      get: () => Promise.reject(new Error("down")),
      set: () => Promise.reject(new Error("down")),
      del: () => Promise.reject(new Error("down")),
      cas: () => Promise.reject(new Error("down")),
      apply: () => Promise.reject(new Error("down")),
    };
    setKvForTests(broken);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await reserve("free", 100, day)).not.toBeNull();
    expect(await reserve("free", 1, day)).toBeNull();
  });
});
