import { describe, expect, it } from "vitest";
import { cleanDedication, cleanSaying, defaultDedication, spoken } from "@/lib/voice-check";

// Task 12: the spelling for the ear and the movie's last line.
describe("how the name is said", () => {
  it("takes a spelling in any alphabet, with phone punctuation normalized", () => {
    expect(cleanSaying("  MY-uh ")).toBe("MY-uh");
    expect(cleanSaying("zor‐BAH")).toBe("zor-BAH"); // a phone's hyphen
    expect(cleanSaying("O’Bri-en")).toBe("O'Bri-en");
    expect(cleanSaying("Мирослава")).toBe("Мирослава");
    expect(cleanSaying("")).toBe("");
    expect(cleanSaying(undefined)).toBe("");
  });
  it("refuses what can't be a spelling of a name", () => {
    for (const bad of ["1234", "-uh", "ZOR<b>", "x".repeat(41), "a@b", 5]) expect(cleanSaying(bad)).toBeNull();
  });
});

describe("the dedication", () => {
  it("is one short sentence without links", () => {
    expect(cleanDedication("  For  Max,  with love from Mom! ")).toBe("For Max, with love from Mom!");
    expect(cleanDedication("“Happy birthday,” Max — love, Dad & Mom (2026)")).toBe('"Happy birthday," Max - love, Dad & Mom (2026)');
    for (const bad of ["", "   ", "x".repeat(81), "see www.shop.test", "mail me@x.org", "go to https://a", "buy at shop.com", "<b>hi</b>", 7]) {
      expect(cleanDedication(bad)).toBeNull();
    }
  });
  it("names who the movie is from when the form says so", () => {
    expect(defaultDedication("Max", "Grandma")).toBe("This movie is for Max, with love from Grandma.");
    expect(defaultDedication("Max", "Family friend")).toBe("This movie is for Max, with love.");
    expect(defaultDedication("Max", "")).toBe("This movie is for Max, with love.");
  });
});

describe("what the narrator reads", () => {
  it("puts the spelling wherever the name stands as a word of its own", () => {
    expect(spoken("Max's ship. Go, Max!", "Max", "MAHKS")).toBe("MAHKS's ship. Go, MAHKS!");
    expect(spoken("Maxine and Max", "Max", "MAHKS")).toBe("Maxine and MAHKS");
    expect(spoken("Анна-Мария плывёт", "Анна-Мария", "АН-на ма-РИ-я")).toBe("АН-на ма-РИ-я плывёт");
    expect(spoken("A (Max) story", "Max", "")).toBe("A (Max) story");
    expect(spoken("A.Max+", "A.Max+", "ay")).toBe("ay"); // regex characters in a name are plain text
  });
});
