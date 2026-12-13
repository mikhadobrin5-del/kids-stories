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

/**
 * Preview jobs this page has polled, per draft. "Delete my photos" fences and deletes the jobs it sends, so it must
 * send only that draft's: client-side navigation keeps this module alive while the family moves between stories,
 * each with its own draft, and another draft's pictures must survive (Codex review, stage 4).
 */
const polled = new Map<string, Set<string>>();

export function notePolledJob(draftId: string, jobId: string): void {
  if (!draftId || !jobId) return;
  const set = polled.get(draftId) ?? new Set<string>();
  set.add(jobId);
  polled.set(draftId, set);
}

export const polledJobs = (draftId: string): string[] => [...(polled.get(draftId) ?? [])];

export function forgetPolledJobs(draftId: string): void {
  polled.delete(draftId);
}

type Stored = { ref: string } | null | undefined | false; // false: a picture that failed

/** The parts of a preview draft that point to stored files. */
export type PreviewFiles = {
  photoRefs: string[];
  avatar: Stored;
  scenes: Stored[];
  portraits?: Stored[];
  clip?: { url?: string } | null;
  shots?: { url?: string }[];
  narration?: { urls: string[] } | null;
};

/**
 * Every stored file a preview draft points to, for "Delete my photos" (task 06): photos, portrait(s), scenes, clips
 * and the studio narration, whose recordings say the child's name (Codex review, stage 4). Files served through
 * `/api/media?ref=…` are named by that ref.
 */
export function previewRefs(d: PreviewFiles): string[] {
  const fromUrl = (u?: string) => {
    if (!u) return "";
    try {
      return new URL(u, "https://site.invalid").searchParams.get("ref") ?? "";
    } catch {
      return "";
    }
  };
  const assets = [d.avatar, ...d.scenes, ...(d.portraits ?? [])].filter((a): a is { ref: string } => Boolean(a));
  const refs = [
    ...d.photoRefs,
    ...assets.map((a) => a.ref),
    fromUrl(d.clip?.url),
    ...(d.shots ?? []).map((x) => fromUrl(x.url)),
    ...(d.narration?.urls ?? []).map(fromUrl),
  ];
  return [...new Set(refs.filter(Boolean))];
}
