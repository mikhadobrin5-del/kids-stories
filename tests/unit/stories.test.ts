import { describe, expect, it } from "vitest";
import { STORIES, getStory, personalize } from "@/lib/stories";

describe("story templates", () => {
  it("have unique slugs and 5–6 scenes with unique keys", () => {
    expect(new Set(STORIES.map((s) => s.slug)).size).toBe(STORIES.length);
    for (const s of STORIES) {
      expect(s.scenes.length).toBeGreaterThanOrEqual(5);
      expect(s.scenes.length).toBeLessThanOrEqual(6);
      expect(new Set(s.scenes.map((x) => x.key)).size).toBe(s.scenes.length);
      expect(s.outfit.length).toBeGreaterThan(10);
    }
  });
  it("name the hero in the first line and in most of the story", () => {
    for (const s of STORIES) {
      expect(s.scenes[0].caption).toContain("{name}");
      expect(s.scenes.filter((sc) => sc.caption.includes("{name}")).length).toBeGreaterThanOrEqual(s.scenes.length - 2);
    }
  });
  it("find stories by slug and personalize lines", () => {
    expect(getStory("dino-valley")?.title).toBeTruthy();
    expect(getStory("nope")).toBeUndefined();
    expect(personalize("Go, {name}! {name}!", "Mia")).toBe("Go, Mia! Mia!");
  });
});
