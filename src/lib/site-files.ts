import "server-only";
import { createHash } from "node:crypto";
import { sample, type Sample } from "@/lib/sample";
import { privateStorage } from "@/lib/storage";
import { STORIES } from "@/lib/stories";

// The site's own pictures (story posters) and the landing page's sample film were made at fal, which deletes them after
// 30 days. The pages therefore link them as /api/site/<name>: that route keeps a copy in our bucket (made the first
// time a file is asked for) and serves it from there. The name is a hash of the source address, so a new poster gets
// a new name and the old one can be cached for long. Without B2 the pages use the source address, as before.

const name = (source: string) => {
  const ext = /\.(jpe?g|png|webp|mp4|vtt)$/i.exec(new URL(source).pathname)?.[1].toLowerCase();
  return ext ? `${createHash("sha256").update(source).digest("hex").slice(0, 16)}.${ext === "jpeg" ? "jpg" : ext}` : null;
};

/** The address a page uses for one of the site's own files. */
export function siteFile(source: string): string {
  const n = source && privateStorage() ? name(source) : null;
  return n ? `/api/site/${n}` : source;
}

/** The sample film, served from our own copy. */
export function siteSample(): Sample | null {
  const s = sample();
  return s && { video: siteFile(s.video), poster: siteFile(s.poster), captions: siteFile(s.captions) };
}

/** Where a file served as /api/site/<name> came from: only the posters and the sample film, nothing else. */
export function siteSource(wanted: string): string | null {
  const s = sample();
  const all = [...STORIES.map((x) => x.image), s?.video, s?.poster, s?.captions];
  return all.find((x): x is string => !!x && name(x) === wanted) ?? null;
}
