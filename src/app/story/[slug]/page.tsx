import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Landing from "@/components/Landing";
import { sales } from "@/lib/sales";
import { siteFile } from "@/lib/site-files";
import { STORIES, getStory } from "@/lib/stories";

// A story's own landing page, for ads (audit task 09): the headline, the first picture and the story match the ad,
// and the main button goes straight to this story's free preview.

export function generateStaticParams() {
  return STORIES.map((s) => ({ slug: s.slug }));
}

export async function generateMetadata({ params }: PageProps<"/story/[slug]">): Promise<Metadata> {
  const story = getStory((await params).slug);
  if (!story) return {};
  const title = `${story.title}: your child as the hero`;
  const description = `One photo, one little hero: watch your child step into ${story.world}. Free preview in about two minutes, no card needed.`;
  return {
    title,
    description,
    alternates: { canonical: `/story/${story.slug}` },
    openGraph: {
      title,
      description,
      ...(story.image ? { images: [{ url: siteFile(story.image) }] } : {}),
    },
  };
}

export default async function StoryLanding({ params }: PageProps<"/story/[slug]">) {
  const story = getStory((await params).slug);
  if (!story) notFound();
  return <Landing open={sales().open} story={story} />;
}
