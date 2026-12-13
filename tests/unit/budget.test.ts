import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyCapCents, refund, reserve, spentToday } from "@/lib/budget";
import { type Kv, MemoryKv, setKvForTests } from "@/lib/kv";

const day = new Date("2026-12-13T12:00:00Z");

beforeEach(() => setKvForTests(new MemoryKv()));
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
    expect(await reserve("free", 60, day)).toBe(true);
    expect(await reserve("free", 60, day)).toBe(false);
    expect(await spentToday("free", day)).toBe(60);
    expect(await reserve("free", 40, day)).toBe(true);
    expect(await spentToday("free", day)).toBe(100);
  });
  it("keeps pots apart and starts fresh the next day", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    expect(await reserve("free", 100, day)).toBe(true);
    expect(await reserve("studio", 100, day)).toBe(true);
    expect(await reserve("free", 1, day)).toBe(false);
    expect(await reserve("free", 1, new Date("2026-12-14T00:00:01Z"))).toBe(true);
  });
  it("gives back a reservation for a call that never went out", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    await reserve("free", 100, day);
    await refund("free", 100, day);
    expect(await spentToday("free", day)).toBe(0);
    expect(await reserve("free", 100, day)).toBe(true);
  });
  it("a closed pot refuses everything", async () => {
    vi.stubEnv("DAILY_STUDIO_BUDGET_USD", "0");
    expect(await reserve("studio", 1, day)).toBe(false);
  });
  it("falls back to a local counter when the shared store is down", async () => {
    vi.stubEnv("DAILY_BUDGET_USD", "1");
    const broken: Kv = {
      shared: true,
      incrBy: () => Promise.reject(new Error("down")),
      get: () => Promise.reject(new Error("down")),
      set: () => Promise.reject(new Error("down")),
      del: () => Promise.reject(new Error("down")),
    };
    setKvForTests(broken);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await reserve("free", 100, day)).toBe(true);
    expect(await reserve("free", 1, day)).toBe(false);
  });
});
