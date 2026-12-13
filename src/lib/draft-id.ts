/**
 * "Start over with different photos": the form keeps who the movie is for, everything made from the old photos is
 * dropped, and the draft gets a new id. The id ties a preview to its order (one order per draft), so a new preview
 * must never reuse the id of one that may already be paid for, e.g. in another tab.
 */
export function startOverPatch() {
  return {
    id: crypto.randomUUID(),
    phase: "form" as const,
    step: 2,
    photoRefs: [] as string[],
    avatar: null,
    avatarJob: "",
    sceneJobs: [] as string[],
    scenes: [] as never[],
    faces: [] as never[],
    clip: { state: "idle" as const },
    shots: [] as never[],
    error: "",
  };
}

/**
 * The id to check out with. Another tab may have saved the same preview under another id (both gave it one before
 * either saw the other's): then both use the saved id, so one preview never gets two orders. A saved draft with
 * other photos is a different preview (another tab started over), and its id is not ours to take.
 */
export function checkoutDraftId(current: { id: string; photoRefs: string[] }, saved: { id?: unknown; photoRefs?: unknown } | null): string {
  const same = Array.isArray(saved?.photoRefs) && JSON.stringify(saved.photoRefs) === JSON.stringify(current.photoRefs);
  return same && typeof saved?.id === "string" && saved.id ? saved.id : current.id;
}
