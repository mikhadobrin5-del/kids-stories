import { describe, expect, it } from "vitest";
import { OFFERS, formatUsd, perMovie } from "@/lib/offers";

describe("offers", () => {
  it("formats whole and fractional dollars", () => {
    expect(formatUsd(3900)).toBe("$39");
    expect(formatUsd(4999)).toBe("$49.99");
  });
  it("prices the single movie at $39 and the pack per movie", () => {
    expect(OFFERS.single.priceCents).toBe(3900);
    expect(perMovie("pack3")).toBe("$23");
  });
});
