import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Landing from "@/components/Landing";
import { sample } from "@/lib/sample";
import { STORIES, getStory } from "@/lib/stories";

// Audit task 09: the landing page's first screen and a story's own page for ads.

const html = (open: boolean, slug?: string) => renderToStaticMarkup(createElement(Landing, { open, story: slug ? getStory(slug) : undefined }));
const heroOf = (page: string) => page.slice(0, page.indexOf('id="stories"') > 0 ? page.indexOf('id="stories"') : page.indexOf('id="how"'));

afterEach(() => vi.unstubAllEnvs());

describe("landing page (task 09)", () => {
  it("the first screen has one main button, the promise, the price paid once and the trust line", () => {
    const hero = heroOf(html(true));
    expect(hero.match(/class="btn btn-primary/g)).toHaveLength(1);
    expect(hero).toMatch(/<a id="hero-cta"[^>]*href="#stories"/);
    expect(hero).toContain("One photo.");
    expect(hero).toContain("US$39</strong>, paid once");
    expect(hero).toContain("For parents and authorized adults");
    expect(hero).toContain('href="/terms#refunds"');
    expect(hero).not.toMatch(/a few photos/i);
  });

  it("says honestly when ordering isn't open yet", () => {
    expect(heroOf(html(false))).toContain("Ordering opens soon: the full movie will be");
    expect(heroOf(html(true))).not.toContain("Ordering opens soon");
  });

  it("a story's own page leads with that story and its button goes straight to its preview", () => {
    const page = html(true, "dino-valley");
    const hero = heroOf(page);
    expect(hero).toContain("Watch your child step into Dino Valley.");
    expect(hero).toMatch(/<a id="hero-cta"[^>]*href="\/create\/dino-valley"/);
    expect(hero).toContain(getStory("dino-valley")!.image!);
    expect(page).toContain("Or pick another world");
    const others = page.split("Or pick another world")[1].split('id="final-cta"')[0];
    expect(others.match(/href="\/create\/[a-z-]+"/g)).toHaveLength(STORIES.length - 1);
    expect(others).not.toContain('href="/create/dino-valley"');
  });

  it("story cards tell the length, the scenes, the narration and the ages", () => {
    const page = html(true);
    expect(page).toContain("About 1 minute");
    expect(page).toContain("Narrated with their name");
    expect(page).toContain("For kids up to 12");
    expect(page).toContain('href="/order"');
  });

  it("shows a real movie sample only when the owner set one: silent, with a sound button", () => {
    expect(html(true)).not.toContain('id="sample"');
    vi.stubEnv("NEXT_PUBLIC_SAMPLE_VIDEO_URL", "https://media.site.test/sample.mp4");
    vi.stubEnv("NEXT_PUBLIC_SAMPLE_CAPTIONS_URL", "https://media.site.test/sample.vtt");
    const page = html(true);
    expect(page).toContain('id="sample"');
    expect(page).toContain("▶ Watch a real movie sample");
    expect(page).toMatch(/<video[^>]*muted=""/);
    expect(page).toContain('kind="captions"');
    expect(page).toContain("Play the movie with sound");
    expect(page).not.toContain("autoPlay");
  });

  it("accepts only https addresses for the sample", () => {
    expect(sample({ NEXT_PUBLIC_SAMPLE_VIDEO_URL: "javascript:alert(1)" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(sample({ NEXT_PUBLIC_SAMPLE_VIDEO_URL: "http://x.test/a.mp4" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(sample({ NEXT_PUBLIC_SAMPLE_VIDEO_URL: "https://x.test/a.mp4", NEXT_PUBLIC_SAMPLE_POSTER_URL: "data:x" } as unknown as NodeJS.ProcessEnv)).toEqual({
      video: "https://x.test/a.mp4",
      poster: "",
      captions: "",
    });
  });
});
