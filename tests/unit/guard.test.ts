import { describe, expect, it } from "vitest";
import { LIMITS, guard } from "@/lib/guard";

const req = (ip: string, origin?: string, host = "site.test") =>
  new Request("https://site.test/api/x", {
    method: "POST",
    headers: { "x-forwarded-for": ip, host, ...(origin ? { origin } : {}) },
  });

describe("guard", () => {
  it("refuses other sites", async () => {
    const r = guard(req("1.1.1.1", "https://evil.test"), "avatar");
    expect(r?.status).toBe(403);
  });
  it("lets the same site through until the hourly limit, per IP", () => {
    for (let i = 0; i < LIMITS.clip; i++) expect(guard(req("2.2.2.2", "https://site.test"), "clip")).toBeNull();
    expect(guard(req("2.2.2.2", "https://site.test"), "clip")?.status).toBe(429);
    expect(guard(req("3.3.3.3", "https://site.test"), "clip")).toBeNull();
  });
});
