import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type Photo, PhotoSlots, photoHints } from "@/components/PhotoSlots";

// Task 10 (audit §04): one clear photo first, more angles optional, concrete hints, drawn examples.

const none = { small: false, dark: false, blurry: false, wide: false };
const photo = (slot: number, checks = none): Photo => ({
  id: `p${slot}`,
  file: new File([], "photo.jpg"),
  baseUrl: `blob:${slot}`,
  url: `blob:${slot}`,
  slot,
  width: 900,
  height: 1200,
  short: 900,
  crop: null,
  checks,
});
const html = (photos: Photo[], open = false) =>
  renderToStaticMarkup(createElement(PhotoSlots, { photos, name: "Max", open, onAdd: () => {}, onRemove: () => {}, onCrop: () => {} }));

describe("the photo step (task 10)", () => {
  it("starts with one big slot: one clear photo is enough", () => {
    const page = html([]);
    expect(page).toContain("One clear photo is enough");
    expect(page.match(/type="file"/g)).toHaveLength(1);
    expect(page).not.toContain("Add another angle");
    expect(page).not.toMatch(/Likeness/);
    // iPhones convert HEIC themselves only when the page doesn't ask for it (the server render is the safe list).
    expect(page).toContain('accept="image/jpeg,image/png,image/webp"');
  });

  it("after the first photo: a count, crop and change, and the optional angles behind one button", () => {
    const page = html([photo(0)]);
    expect(page).toContain("1 photo added");
    expect(page).toContain("✂️ Crop");
    expect(page).toContain("+ Add another angle");
    expect(page).not.toContain("Head to toe");
    expect(html([photo(0)], true)).toContain("Head to toe"); // the studio shows them at once
    expect(html([photo(0), photo(3)])).toContain("2 photos added");
  });

  it("shows drawn good and bad examples, never a real photo", () => {
    const page = html([]);
    for (const text of ["Face big and clear", "Too far away", "Only Max", "Other people", "Dark or blurry", "Sunglasses"]) expect(page).toContain(text);
    expect(page).not.toMatch(/<img[^>]*src="(?!blob:)/);
  });

  it("gives one concrete fix per problem", () => {
    const hints = photoHints({ small: true, dark: true, blurry: true, wide: true }, "Max").map((h) => h.text);
    expect(hints).toHaveLength(4);
    expect(hints.join(" ")).toMatch(/held still/);
    expect(hints.join(" ")).toMatch(/daylight or by a window/);
    expect(hints.join(" ")).toMatch(/not|than a screenshot/);
    expect(hints.join(" ")).toContain("Crop it to just Max");
    expect(photoHints(none, "Max")).toEqual([]);
    const page = html([photo(0, { ...none, blurry: true })]);
    expect(page).toContain("Looks a little blurry");
  });
});
