import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import Wizard from "@/components/Wizard";
import { sales } from "@/lib/sales";
import { siteFile } from "@/lib/site-files";
import { STORIES, getStory } from "@/lib/stories";

export function generateStaticParams() {
  return STORIES.map((s) => ({ story: s.slug }));
}

export async function generateMetadata(props: PageProps<"/create/[story]">): Promise<Metadata> {
  const story = getStory((await props.params).story);
  return story ? { title: `${story.title}: free personalized preview`, description: story.tagline } : {};
}

export default async function CreatePage(props: PageProps<"/create/[story]">) {
  const { story: slug } = await props.params;
  const story = getStory(slug);
  if (!story) notFound();
  const open = sales().open;
  return (
    <div className="mx-auto max-w-3xl px-4 pt-4 pb-10">
      <Link href="/#stories" className="inline-flex min-h-11 items-center text-sm font-bold text-muted hover:text-foreground">
        ← All stories
      </Link>
      <div className={`relative mt-1 overflow-hidden rounded-[1.75rem] bg-gradient-to-br ${story.theme} px-5 py-6 text-white shadow-lg`}>
        {story.sparkles.map((e, j) => (
          <span
            key={j}
            aria-hidden
            className="absolute hidden animate-twinkle text-lg sm:block"
            style={{ right: `${[4, 16, 28, 9][j]}%`, top: `${[14, 60, 22, 78][j]}%`, animationDelay: `${j * 0.5}s` }}
          >
            {e}
          </span>
        ))}
        <div className="relative flex items-center gap-4">
          {story.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={siteFile(story.image)}
              alt=""
              className="h-20 w-16 shrink-0 rounded-2xl object-cover shadow-lg ring-2 ring-white/60 sm:h-24 sm:w-20"
            />
          ) : (
            <span className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl bg-white/20 text-4xl backdrop-blur">{story.cover}</span>
          )}
          <div>
            <p className="text-xs font-extrabold tracking-[0.2em] text-white/80 uppercase">
              Free personalized preview{open ? "" : " · ordering opens soon"}
            </p>
            <h1 className="font-display text-2xl leading-tight font-bold sm:text-3xl">{story.title}</h1>
            <p className="text-sm text-white/85">{story.tagline}</p>
          </div>
        </div>
      </div>
      <Wizard story={story} salesOpen={open} />
    </div>
  );
}
