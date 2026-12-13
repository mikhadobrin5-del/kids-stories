import type { Metadata } from "next";
import LikenessLab from "@/components/LikenessLab";
import { STORIES } from "@/lib/stories";

export const metadata: Metadata = { title: "Likeness lab", robots: { index: false, follow: false } };

// Hidden team page: compares ways of keeping the child's face on the photos of an existing preview draft,
// then lets the parent rate the results blind. Not linked from the site.
export default function LabPage() {
  const stories = STORIES.map((s) => ({ slug: s.slug, title: s.title, scenes: s.scenes.map((x) => x.key) }));
  return (
    <div className="mx-auto max-w-5xl px-4 pt-6 pb-16">
      <LikenessLab stories={stories} />
    </div>
  );
}
