import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryKv, setKvForTests } from "@/lib/kv";
import { type OrderContent, orderForDraft, transition } from "@/lib/orders";
import { checkoutDraftId, forgetPolledJobs, notePolledJob, polledJobs, startOverPatch } from "@/lib/draft-id";

// The preview page ties a preview to its order by the draft id (one order per draft). Codex review, stage 3 round 8:
// a family that paid in one tab and then started over with new photos in another must get a new order.

const content: OrderContent = {
  story: "dino-valley",
  offer: "single",
  childName: "Zorbalina",
  age: 3,
  relationship: "Dad",
  look: "toon",
  email: "parent@site.test",
  photoRefs: ["https://v3.fal.media/files/p.jpg"],
  avatarRef: "https://v3.fal.media/files/a.jpg",
  sceneRefs: ["https://v3.fal.media/files/s1.jpg"],
};

beforeEach(() => setKvForTests(new MemoryKv()));
afterEach(() => setKvForTests(null));

describe("draft ids on the preview page", () => {
  it("starting over gives the draft a new id and drops what the old photos made", () => {
    const a = startOverPatch();
    const b = startOverPatch();
    expect(a.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.id).not.toBe(b.id);
    expect(a).toMatchObject({ phase: "form", photoRefs: [], avatar: null, scenes: [], shots: [] });
  });

  it("a preview made after starting over checks out as a new order, not the paid one", async () => {
    const oldId = crypto.randomUUID();
    const paid = await orderForDraft(oldId, content, "v1");
    await transition(paid.id, ["checkout"], "paid", "test");
    const newPhotos = ["https://v3.fal.media/files/p2.jpg"];
    const fresh = { id: startOverPatch().id, photoRefs: newPhotos };
    // The other tab, still on the paid preview, saved its draft last: its id is not taken.
    const id = checkoutDraftId(fresh, { id: oldId, photoRefs: content.photoRefs });
    expect(id).toBe(fresh.id);
    const next = await orderForDraft(id, { ...content, photoRefs: newPhotos }, "v1");
    expect(next.id).not.toBe(paid.id);
    expect(next.status).toBe("checkout");
  });

  it("two tabs of the same preview still share one id (Codex review, stage 2)", () => {
    const photos = ["https://v3.fal.media/files/p.jpg"];
    expect(checkoutDraftId({ id: "tab-b", photoRefs: photos }, { id: "tab-a", photoRefs: [...photos] })).toBe("tab-a");
    expect(checkoutDraftId({ id: "tab-b", photoRefs: photos }, null)).toBe("tab-b");
    expect(checkoutDraftId({ id: "tab-b", photoRefs: photos }, { id: 42, photoRefs: photos })).toBe("tab-b");
  });
});

describe("preview jobs per draft (Codex review, stage 4)", () => {
  it("deleting one story's preview sends only that draft's jobs, never another story's", () => {
    const a = crypto.randomUUID(); // story A's draft, previewed first
    const b = crypto.randomUUID(); // story B's, opened next without a page reload
    notePolledJob(a, "job-a1");
    notePolledJob(a, "job-a2");
    notePolledJob(b, "job-b1");
    expect(polledJobs(b)).toEqual(["job-b1"]);
    forgetPolledJobs(b); // B deleted
    expect(polledJobs(b)).toEqual([]);
    expect(polledJobs(a)).toEqual(["job-a1", "job-a2"]); // A keeps its own
    notePolledJob("", "job-x"); // a job before the draft had an id is nobody's
    expect(polledJobs("")).toEqual([]);
  });
});
