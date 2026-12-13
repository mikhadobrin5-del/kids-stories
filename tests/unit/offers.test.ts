import { describe, expect, it } from "vitest";
import { MOVIE, MOVIE_POINTS, OFFERS, OFFERS_ON_SALE, PACK_ENABLED, formatUsd, onSale, perMovie, supportEmail, usd } from "@/lib/offers";

describe("offers", () => {
  it("formats whole and fractional dollars", () => {
    expect(formatUsd(3900)).toBe("$39");
    expect(formatUsd(4999)).toBe("$49.99");
    expect(usd(3900)).toBe("US$39");
  });
  it("prices the single movie at $39 and the pack per movie", () => {
    expect(OFFERS.single.priceCents).toBe(3900);
    expect(perMovie("pack3")).toBe("$23");
  });
  it("sells only the single movie while the pack is off (task 03)", () => {
    expect(PACK_ENABLED).toBe(false);
    expect(OFFERS_ON_SALE).toEqual(["single"]);
    expect(onSale("single")).toBe(true);
    expect(onSale("pack3")).toBe(false);
    expect(onSale("anything")).toBe(false);
  });
  it("says what the movie is: length, format, delivery and refund (task 03)", () => {
    const text = MOVIE_POINTS.join(" ");
    expect(text).toContain(MOVIE.length);
    expect(text).toContain("MP4");
    expect(text).toContain(`${MOVIE.deliveryHours} hours`);
    expect(text).toContain(`${MOVIE.refundDays} days`);
  });
});

describe("supportEmail (task 02)", () => {
  it("never returns a placeholder address", () => {
    expect(supportEmail(undefined)).toBeNull();
    expect(supportEmail("")).toBeNull();
    expect(supportEmail("hello@example.com")).toBeNull();
    expect(supportEmail("help@mail.example.org")).toBeNull();
    expect(supportEmail("not an email")).toBeNull();
  });
  it("returns a real address", () => {
    expect(supportEmail(" help@thatsme.test ")).toBe("help@thatsme.test");
  });
});
