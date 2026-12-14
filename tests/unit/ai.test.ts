import { describe, expect, it } from "vitest";
import { ageLine, avatarPrompt, facePasses, isFalUrl, parseAge, parseFaceScore, scenePrompt } from "@/lib/ai";

describe("parseAge", () => {
  it("accepts half-year steps from under one to 14", () => {
    expect(parseAge(0.5)).toBe(0.5);
    expect(parseAge(2)).toBe(2);
    expect(parseAge("3.5")).toBe(3.5);
    expect(parseAge(2.3)).toBe(2.5);
  });
  it("rejects anything else", () => {
    for (const v of [0, 15, -1, "", "abc", null, undefined, NaN, {}]) expect(parseAge(v)).toBeNull();
  });
});

describe("ageLine", () => {
  it("is empty without an age and keeps toddlers little", () => {
    expect(ageLine(null)).toBe("");
    expect(ageLine(2)).toContain("2 years old");
    expect(ageLine(2)).toContain("toddler proportions");
    expect(ageLine(0.5)).toContain("under one year");
  });
});

describe("prompts", () => {
  it("always carry the identity rules and the age", () => {
    const a = avatarPrompt("real", 3, 2);
    expect(a).toContain("These 3 photos all show the same real child");
    expect(a).toContain("Preserve this exact child's identity");
    const s = scenePrompt("the child on a beach", "a yellow raincoat", "toon", 1, 4);
    expect(s).toContain("Image 2 is a real photo");
    expect(s).toContain("a yellow raincoat");
    expect(s).toContain("medium shot");
    expect(s).toContain("4 years old");
  });
});

describe("parseFaceScore", () => {
  it("takes the last JSON score", () => {
    expect(parseFaceScore('thinking {"score": 3} ... final {"score": 7, "why": "ok"}')).toBe(7);
    expect(parseFaceScore("I'd say 6/10")).toBe(6);
  });
  it("returns null for unreadable or out-of-range answers", () => {
    expect(parseFaceScore("no idea")).toBeNull();
    expect(parseFaceScore('{"score": 42}')).toBeNull();
  });
  it("fails open: an unchecked scene passes", () => {
    expect(facePasses(null)).toBe(true);
    expect(facePasses(5)).toBe(false);
    expect(facePasses(6)).toBe(true);
  });
});

describe("isFalUrl", () => {
  it("only trusts fal hosts over https", () => {
    expect(isFalUrl("https://v3.fal.media/files/x.jpg")).toBe(true);
    expect(isFalUrl("https://fal.media/x.jpg")).toBe(true);
    expect(isFalUrl("http://v3.fal.media/x.jpg")).toBe(false);
    expect(isFalUrl("https://fal.media.evil.com/x.jpg")).toBe(false);
    expect(isFalUrl("https://example.com/x.jpg")).toBe(false);
    expect(isFalUrl(42)).toBe(false);
  });
});
