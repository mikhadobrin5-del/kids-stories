import { describe, expect, it } from "vitest";
import { NAME_HINT, cleanName } from "@/lib/names";
import { getStory, personalize } from "@/lib/stories";

// Audit check Q02: short, compound, apostrophe, diacritics and non-Latin names, as phones type them.

describe("the child's name (Q02)", () => {
  it("accepts names in any alphabet, as typed on a phone", () => {
    const cases: [string, string][] = [
      ["Al", "Al"],
      ["  Max  ", "Max"],
      ["Mary-Kate", "Mary-Kate"],
      ["Mary–Kate", "Mary-Kate"], // an en dash from autocorrect
      ["Anna  Sofia", "Anna Sofia"],
      ["O’Brien", "O'Brien"], // iOS "smart" apostrophe
      ["D'Angelo", "D'Angelo"],
      ["J. R.", "J. R."],
      ["Zoë", "Zoë"],
      ["José", "José"],
      ["Łukasz", "Łukasz"],
      ["Nguyễn", "Nguyễn"], // decomposed accents become one letter each (NFC)
      ["Мирослава", "Мирослава"],
      ["Анна-Мария", "Анна-Мария"],
      ["李小龙", "李小龙"],
      ["محمد", "محمد"],
      ["Ли", "Ли"],
    ];
    for (const [typed, stored] of cases) expect(cleanName(typed), typed).toBe(stored);
    expect(cleanName("Nguyễn")!.length).toBe(6);
  });

  it("refuses what can't be a name, with a hint the form shows", () => {
    for (const bad of ["", "   ", "1234", "Max😀", "<b>Max</b>", "'Max", "-Ann", "a".repeat(41), "Max/../x", 42, null]) {
      expect(cleanName(bad), String(bad)).toBeNull();
    }
    expect(cleanName("a".repeat(40))).toBe("a".repeat(40));
    expect(NAME_HINT).toMatch(/letters/);
  });

  it("goes into every caption and narration line whole", () => {
    const story = getStory("christmas-helper")!;
    for (const name of ["O'Brien", "Анна-Мария", "李小龙", "Zoë"]) {
      const lines = story.scenes.map((sc) => personalize(sc.caption, name));
      expect(lines.some((l) => l.includes(name))).toBe(true);
      expect(lines.join(" ")).not.toContain("{name}");
      const ru = story.scenes.map((sc) => personalize(sc.ru ?? sc.caption, name));
      expect(ru.join(" ")).not.toContain("{name}");
    }
  });
});
