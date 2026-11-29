import { notFound } from "next/navigation";
import Wizard from "@/components/Wizard";
import { STORIES, getStory } from "@/lib/stories";

export function generateStaticParams() {
  return STORIES.map((s) => ({ story: s.slug }));
}

export default async function CreatePage(props: PageProps<"/create/[story]">) {
  const { story: slug } = await props.params;
  const story = getStory(slug);
  if (!story) notFound();
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-center text-sm font-bold uppercase tracking-widest text-accent">Free personalized preview</p>
      <h1 className="mt-2 text-center text-3xl font-extrabold sm:text-4xl">
        {story.cover} {story.title}
      </h1>
      <Wizard story={story} />
    </div>
  );
}
